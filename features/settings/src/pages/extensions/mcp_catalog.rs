//! Built-in MCP entries, shown only when the server advertises the matching integration.

use opencode_i18n::t;
use opencode_kit::integration::{Integration, McpServer};
use opencode_ui::palette::{Pal, kit};
use opencode_ui::widgets;
use rune::{El, Tx, col, icon, text};
use rune_kit::{ButtonVariant, ControlSize};
use rune_theme_opencode::icons as ic;

use super::{BODY, NAME, catalog_with, extension_row};
use crate::host::SettingsHost;

struct CatalogMcp {
    server: &'static str,
    integration: &'static str,
    name: &'static str,
    description: fn() -> &'static str,
}

const MCP_CATALOG: &[CatalogMcp] = &[
    CatalogMcp {
        server: "snowflake",
        integration: "mcp-snowflake",
        name: "Snowflake",
        description: || t!("rune.mcpCatalog.snowflake"),
    },
    CatalogMcp {
        server: "bigquery",
        integration: "mcp-bigquery",
        name: "BigQuery",
        description: || t!("rune.mcpCatalog.bigquery"),
    },
    CatalogMcp {
        server: "databricks",
        integration: "mcp-databricks",
        name: "Databricks",
        description: || t!("rune.mcpCatalog.databricks"),
    },
];

/// Whether an integration belongs to a built-in MCP, rather than a model provider.
pub fn is_mcp_catalog_integration(integration: &str) -> bool {
    MCP_CATALOG.iter().any(|entry| entry.integration == integration)
}

fn catalog_mcp(server: &McpServer) -> Option<&'static CatalogMcp> {
    MCP_CATALOG.iter().find(|entry| entry.server == server.name && server.integration.as_deref() == Some(entry.integration))
}

fn mcp_integration<'a>(s: &'a dyn SettingsHost, entry: &CatalogMcp) -> Option<&'a Integration> {
    s.integrations(None)?.iter().find(|i| i.id == entry.integration)
}

/// Membership follows the stored credential, not whether the server currently needs auth.
pub(super) fn in_mcp_catalog(s: &dyn SettingsHost, server: &McpServer) -> bool {
    catalog_mcp(server)
        .and_then(|entry| mcp_integration(s, entry))
        .is_some_and(|i| !i.connections.iter().any(|c| c.credential))
}

/// Uses the list card and row rhythm from packages/app/src/settings/providers/extensions.tsx.
pub(super) fn mcp_catalog_section<H: SettingsHost + 'static>(s: &H, p: &Pal, list: &[McpServer]) -> Option<El> {
    let entries: Vec<_> = MCP_CATALOG.iter().filter(|entry| list.iter().any(|m| {
        m.name == entry.server && in_mcp_catalog(s, m)
    })).collect();
    if entries.is_empty() {
        return None;
    }
    let rows = entries.iter().copied().enumerate().map(|(index, entry)| {
        let connect = widgets::button(t!("common.connect"), ButtonVariant::GhostMuted)
            .control_size(ControlSize::Regular)
            .disabled(!s.can_write())
            .on_press_tx(move |s: &mut H, tx: &mut Tx| s.open_mcp_catalog_connect(entry.integration, tx))
            .build(kit(p))
            .key(format!("settings-mcp-catalog-connect-{}", entry.server));
        extension_row(
            p,
            format!("settings-mcp-catalog-{}", entry.server),
            icon(&ic::CUBE, 16.0).color(p.icon_muted),
            col().min_w(0.0).shrink().gap(2.0)
                .child(text(entry.name).font(NAME).color(p.text).truncate())
                .child(text((entry.description)()).font(BODY).color(p.muted).truncate()),
            None,
            Some(connect),
            index + 1 == entries.len(),
        )
    }).collect();
    Some(super::super::section(
        p,
        "settings-mcp-catalog",
        Some(t!("rune.mcpCatalog.title")),
        catalog_with(p, "settings-mcp-catalog-list", rows, false),
    ))
}
