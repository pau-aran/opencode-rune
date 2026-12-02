#!/usr/bin/env bash
# Builds the film's sound into video/.cache/audio.wav: six passages from Pep
# Guardiola's speech at the Parlament de Catalunya (8 September 2011, Medalla
# d'Honor), each placed where the picture answers it, over a quiet held chord.
# The speech is TV3's recording and stays in .cache (not ours to publish).
# Needs: curl, ffmpeg.
set -euo pipefail
cd "$(dirname "$0")"

SRC=.cache/speech/guardiola.mp4
SRC_URL="https://mp4-down-high-int.3catvideos.cat/6/2/1315507962526.mp4"  # 3cat.cat video 3678250
DURATION=76.5
mkdir -p .cache/speech
[ -s "$SRC" ] || curl -sS -A "Mozilla/5.0" -o "$SRC" "$SRC_URL"

# in the speech: from, to | in the film: at | what he says
clips=(
  "141.42|148.95|0.80"   # Jo només tinc una cosa que m'imputo. Estimo el meu ofici. Tinc passió pel meu ofici, creieu-me, l'adoro.
  "419.45|423.00|11.95"  # He après que els retrets i les excuses no serveixen absolutament per res.
  "288.56|305.75|15.90"  # ...la passió que sento pel meu ofici, que imagino que és la mateixa que tenen vostès... metgesses, forners, professors d'escola, paletes com era el meu pare... jo reivindico l'amor per aquest ofici.
  "157.00|167.22|37.00"  # Al final, tot es redueix a instants... sempre hi ha un moment que ens fa joia.
  "540.25|543.20|57.40"  # Jo només vull fer el meu ofici, que tant estimo, el millor possible.
  "615.15|625.70|63.13"  # I no oblideu mai que si ens aixequem ben d'hora, ben d'hora, ben d'hora, i no hi ha retrets, no hi ha excuses, i ens posem a pencar, som un país imparable. Creieu-me que som imparables.
)

filter="" ; mix=""
for i in "${!clips[@]}"; do
  IFS='|' read -r from to at <<<"${clips[$i]}"
  len=$(awk "BEGIN { print $to - $from }")
  ms=$(awk "BEGIN { printf \"%d\", $at * 1000 }")
  filter+="[0:a]atrim=$from:$to,asetpts=PTS-STARTPTS,highpass=f=90,acompressor=threshold=-20dB:ratio=3:makeup=4,afade=t=in:d=0.06,afade=t=out:st=$(awk "BEGIN { print $len - 0.12 }"):d=0.12,adelay=$ms:all=1[c$i];"
  mix+="[c$i]"
done
# The bed: an open D chord of plain sine tones, very low, breathing slowly.
bed="sine=f=73.42:d=$DURATION[s1];sine=f=110:d=$DURATION[s2];sine=f=146.83:d=$DURATION[s3];sine=f=220:d=$DURATION[s4];"
bed+="[s1][s2][s3][s4]amix=inputs=4:normalize=0,tremolo=f=0.12:d=0.35,lowpass=f=600,volume=0.035,afade=t=in:d=3,afade=t=out:st=$(awk "BEGIN { print $DURATION - 4 }"):d=4[bed];"
n=$(( ${#clips[@]} + 1 ))
ffmpeg -v error -y -i "$SRC" -filter_complex "$filter$bed$mix[bed]amix=inputs=$n:normalize=0,alimiter=limit=0.9,apad=whole_dur=$DURATION[out]" \
  -map "[out]" -ac 2 -ar 48000 -t "$DURATION" .cache/audio.wav
echo ".cache/audio.wav"
