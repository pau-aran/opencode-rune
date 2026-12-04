//! Settings › Extensions › Plugins: installing a plugin from a folder or a Git link
//! ([`git_link`]) into `<data>/plugins/<id>`, and uninstalling an installed one. One explicit machine ([`State`], [`step`]); the disk work
//! runs on a worker ([`tasks::run`]) and comes back as an event; a copied plugin goes through the
//! launch path ([`boot::adopt_one`]), so it asks for trust as an installed plugin does at launch.
//!
//! ```text
//! Idle ─ Install ▶ Picking ─ Picked(folder) ▶ Checking ─ Checked(new) ▶ Copying ─ Copied ▶ Idle + Adopt
//!                         └ Picked(none) ▶ Idle      ├ Checked(installed) ▶ ConfirmReplace ─ Confirm ▶ Copying
//!                                                    └ Checked(Err) ▶ Idle + Fail       └ Cancel ▶ Idle
//! Idle ─ InstallLink ▶ EnteringLink ─ Submit(link) ▶ Cloning ─ Cloned(one) ▶ Checking
//!                                  └ Submit(bad) ▶ EnteringLink  ├ Cloned(several) ▶ Choosing ─ Choose ▶ Checking
//!                                                                └ Cloned(Err) ▶ Idle + Fail
//! Idle ─ Update ▶ Cloning (the recorded link)
//! Idle ─ Uninstall ▶ ConfirmUninstall ─ Confirm ▶ Removing + Unload ─ Removed ▶ Idle
//!                                    └ Cancel ▶ Idle
//! ```

use std::path::{Path, PathBuf};

use opencode_i18n::t;
use rune::{FileDialogOptions, Tx};

use super::boot::{self, save_record};
use super::git_link::{self, Cloned, Fetched, Link};
use super::{app_half, dormant, sources};
use crate::App;
use crate::plugin_host::ui::install_dialog;
use crate::plugin_host::{LifeEvent, Tier, drive, server_sources, tasks};

/// Registered in `PluginHostFeature::register`.
pub(crate) static INSTALL: opencode_kernel::Slot<State> = opencode_kernel::Slot::new();

/// A picked folder that reads as a plugin, and the installed folder it replaces, if any.
pub struct Candidate {
    src: PathBuf,
    pub id: String,
    pub name: String,
    replaces: Option<PathBuf>,
    /// The clone it was found in, when it came from a link.
    from: Option<Fetched>,
}

impl Candidate {
    /// The link it came from, if it did.
    pub fn url(&self) -> Option<&str> {
        self.from.as_ref().map(|f| f.link.url.as_str())
    }
}

#[derive(Default)]
pub enum State {
    #[default]
    Idle,
    /// The folder picker is open.
    Picking,
    /// The link field is open; `error` says why the last link was turned down.
    EnteringLink { error: Option<String> },
    /// `git clone` runs for the link `what`.
    Cloning { what: String },
    /// The clone holds several plugins: the user picks one of these folders.
    Choosing(Fetched, Vec<String>),
    /// The picked folder's manifest is being read.
    Checking,
    /// The plugin is installed already: the user says whether to replace it.
    ConfirmReplace(Candidate),
    Copying { name: String },
    ConfirmUninstall { id: String, name: String, dir: PathBuf },
    Removing { name: String },
}

pub enum Event {
    Install,
    Picked(Result<Option<PathBuf>, String>),
    InstallLink,
    Submit(String),
    Cloned(Result<Cloned, String>),
    Choose(String),
    /// Clone again the link installed plugin `name`'s folder `dir` came from.
    Update { name: String, dir: PathBuf },
    Checked(Result<Candidate, String>),
    Confirm,
    Cancel,
    Copied(Result<Box<sources::Found>, String>),
    Uninstall { id: String, name: String, dir: PathBuf },
    Removed(Result<(), String>),
}

pub enum Effect {
    Pick,
    /// Empty the link field.
    ClearLink,
    Clone(Link),
    /// Clone the link recorded in an installed plugin's folder.
    Reclone(PathBuf),
    Check(PathBuf, Option<Fetched>),
    Copy(Candidate),
    /// Take the copied plugin in, in place of the installed one with its id.
    Adopt(Box<sources::Found>),
    /// Stop plugin `id`, take it off the list and forget its record.
    Unload(String),
    Remove(PathBuf),
    Done(String),
    Fail(&'static str, String),
}

pub fn step(state: &mut State, event: Event) -> Vec<Effect> {
    use Event as E;
    use State as S;
    let install_failed = |why| Effect::Fail(t!("rune.plugins.install.failed"), why);
    let (next, effects) = match (std::mem::take(state), event) {
        (S::Idle, E::Install) => (S::Picking, vec![Effect::Pick]),
        (S::Idle, E::Uninstall { id, name, dir }) => (S::ConfirmUninstall { id, name, dir }, vec![]),
        (S::Picking, E::Picked(Ok(None))) => (S::Idle, vec![]),
        (S::Picking, E::Picked(Ok(Some(src)))) => (S::Checking, vec![Effect::Check(src, None)]),
        (S::Idle, E::InstallLink) => (S::EnteringLink { error: None }, vec![Effect::ClearLink]),
        (S::EnteringLink { .. }, E::Submit(text)) => match git_link::parse(&text) {
            Ok(link) => (S::Cloning { what: link.url.clone() }, vec![Effect::Clone(link)]),
            Err(error) => (S::EnteringLink { error: Some(error) }, vec![]),
        },
        (S::Idle, E::Update { name, dir }) => (S::Cloning { what: name }, vec![Effect::Reclone(dir)]),
        (S::Cloning { .. }, E::Cloned(Ok(Cloned::One(f)))) => (S::Checking, vec![Effect::Check(f.dir(), Some(f))]),
        (S::Cloning { .. }, E::Cloned(Ok(Cloned::Several(f, subs)))) => (S::Choosing(f, subs), vec![]),
        (S::Choosing(mut f, subs), E::Choose(sub)) if subs.contains(&sub) => {
            f.link.sub = Some(sub);
            (S::Checking, vec![Effect::Check(f.dir(), Some(f))])
        }
        (S::Picking, E::Picked(Err(why))) | (S::Checking, E::Checked(Err(why))) | (S::Cloning { .. }, E::Cloned(Err(why))) => {
            (S::Idle, vec![install_failed(why)])
        }
        (S::Checking, E::Checked(Ok(c))) if c.replaces.is_some() => (S::ConfirmReplace(c), vec![]),
        (S::Checking, E::Checked(Ok(c))) | (S::ConfirmReplace(c), E::Confirm) => (S::Copying { name: c.name.clone() }, vec![Effect::Copy(c)]),
        (S::ConfirmReplace(_) | S::ConfirmUninstall { .. } | S::EnteringLink { .. } | S::Choosing(..), E::Cancel) => (S::Idle, vec![]),
        (S::Copying { name }, E::Copied(Ok(found))) => {
            (S::Idle, vec![Effect::Adopt(found), Effect::Done(t!("rune.plugins.install.done", name = name))])
        }
        (S::Copying { .. }, E::Copied(Err(why))) => (S::Idle, vec![install_failed(why)]),
        (S::ConfirmUninstall { id, name, dir }, E::Confirm) => (S::Removing { name }, vec![Effect::Unload(id), Effect::Remove(dir)]),
        (S::Removing { name }, E::Removed(Ok(()))) => (S::Idle, vec![Effect::Done(t!("rune.plugins.uninstall.done", name = name))]),
        (S::Removing { .. }, E::Removed(Err(why))) => (S::Idle, vec![Effect::Fail(t!("rune.plugins.uninstall.failed"), why)]),
        (state, _) => (state, vec![]),
    };
    *state = next;
    effects
}

/// Steps the machine with `event` and carries out what the step asks for.
pub fn dispatch(app: &mut App, event: Event, tx: &mut Tx) {
    tx.instant();
    for effect in step(app.kernel.slots.get_mut(&INSTALL), event) {
        match effect {
            Effect::Pick => {
                let options = FileDialogOptions { title: t!("rune.plugins.install.pick").to_owned(), ..Default::default() };
                tx.open_folder(options, |app: &mut App, picked, tx: &mut Tx| {
                    dispatch(app, Event::Picked(picked.map_err(|e| e.to_string())), tx);
                });
            }
            Effect::ClearLink => *app.kernel.slots.get_mut(&install_dialog::LINK) = rune::TextEdit::default(),
            Effect::Clone(link) => work(app, move || Event::Cloned(git_link::fetch(link))),
            Effect::Reclone(dir) => work(app, move || Event::Cloned(git_link::recorded(&dir).and_then(git_link::fetch))),
            Effect::Check(src, from) => {
                let installed: Vec<(String, PathBuf)> = app
                    .plugins
                    .list
                    .iter()
                    .filter(|p| p.tier == Tier::User)
                    .filter_map(|p| Some((p.manifest.id.clone(), p.origin.dir()?.to_owned())))
                    .collect();
                work(app, move || Event::Checked(check(&src, &installed, from)));
            }
            Effect::Copy(c) => work(app, move || Event::Copied(copy(&c))),
            Effect::Adopt(found) => {
                if app.plugins.find(&found.manifest.id).is_some_and(|i| app.plugins.list[i].tier == Tier::User) {
                    unload(app, &found.manifest.id);
                }
                boot::adopt_one(app, *found, None, None);
                boot::watch(app);
            }
            Effect::Unload(id) => {
                unload(app, &id);
                boot::watch(app);
                app.plugins.trusted.remove(&id);
                app.plugins.disabled.remove(&id);
                save_record(app, &id, None);
            }
            Effect::Remove(dir) => work(app, move || Event::Removed(std::fs::remove_dir_all(&dir).map_err(|e| e.to_string()))),
            Effect::Done(title) => crate::status_toast::succeed(app, title, ""),
            Effect::Fail(title, why) => crate::status_toast::fail(app, title, why),
        }
    }
}

/// Runs `job` on a worker; what it returns steps the machine on this window's thread.
fn work(app: &App, job: impl FnOnce() -> Event + Send + 'static) {
    let deliver = app.deliverer();
    tasks::run(move || {
        let event = job();
        deliver(Box::new(move |app: &mut App, tx: &mut Tx| dispatch(app, event, tx)));
    });
}

/// Stops plugin `id` as its switch does, and takes it off the list.
fn unload(app: &mut App, id: &str) {
    let Some(i) = app.plugins.find(id) else { return };
    dormant::forget(app, id);
    drive(app, i, LifeEvent::Disable);
    app_half::stop(id);
    server_sources::forget(id);
    app.plugins.list.remove(i);
}

/// `<data>/plugins`, where installed plugins live.
fn plugins_dir() -> Result<PathBuf, String> {
    let data = crate::dirs::data().ok_or_else(|| t!("rune.plugins.install.noDataDir").to_owned())?;
    Ok(data.canonicalize().unwrap_or(data).join("plugins"))
}

/// Reads the picked folder `src` (in clone `from`, when it came from a link) as a plugin that may
/// be installed; `installed` are the installed plugins' ids and folders.
fn check(src: &Path, installed: &[(String, PathBuf)], from: Option<Fetched>) -> Result<Candidate, String> {
    let root = plugins_dir()?;
    let src = src.canonicalize().map_err(|e| e.to_string())?;
    if root.starts_with(&src) {
        return Err(t!("rune.plugins.install.nested").to_owned());
    }
    let found = opencode_plugin_runtime::sources::read(Tier::User, &src).ok_or_else(|| t!("rune.plugins.install.noManifest").to_owned())?;
    if let Some(e) = found.error {
        return Err(e);
    }
    let id = found.manifest.id;
    if id == "opencode" || sources::builtin_ids().any(|b| b == id) {
        return Err(t!("rune.plugins.install.builtIn", id = id));
    }
    let dest = root.join(&id);
    let replaces = installed.iter().find(|(i, _)| *i == id).map(|(_, d)| d.clone()).or_else(|| dest.exists().then_some(dest));
    Ok(Candidate { src, id, name: found.manifest.name, replaces, from })
}

/// Copies the plugin to a staging folder, then puts it at `<data>/plugins/<id>` in place of what
/// it replaces, records the link it came from, and reads it as launch does.
fn copy(c: &Candidate) -> Result<Box<sources::Found>, String> {
    let io = |e: std::io::Error| e.to_string();
    let root = plugins_dir()?;
    let staging = root.with_file_name("plugins-installing").join(&c.id);
    let dest = root.join(&c.id);
    std::fs::remove_dir_all(&staging).ok();
    copy_dir(&c.src, &staging).map_err(io)?;
    for old in c.replaces.iter().chain([&dest]).filter(|d| d.exists()) {
        std::fs::remove_dir_all(old).map_err(io)?;
    }
    std::fs::create_dir_all(&root).map_err(io)?;
    std::fs::rename(&staging, &dest).map_err(io)?;
    let _ = staging.parent().map(std::fs::remove_dir);
    if let Some(from) = &c.from {
        git_link::record(&dest, &from.link)?;
    }
    let mut found = opencode_plugin_runtime::sources::read(Tier::User, &dest).ok_or_else(|| t!("rune.plugins.install.noManifest").to_owned())?;
    found.hash = Some(sources::content_hash(&found.origin.files()));
    Ok(Box::new(found))
}

/// Copies folder `from` to `to`, without `.git` and `node_modules`.
fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if name == ".git" || name == "node_modules" {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            copy_dir(&path, &to.join(&name))?;
        } else {
            std::fs::copy(&path, to.join(&name))?;
        }
    }
    Ok(())
}

/// Opens `<data>/plugins` in the system's file manager, making it first when it isn't there.
pub fn open_folder() {
    let Ok(dir) = plugins_dir() else { return };
    tasks::run(move || {
        if std::fs::create_dir_all(&dir).is_ok() {
            opencode_plugin_runtime::open_path::open_local_path(&dir);
        }
    });
}
