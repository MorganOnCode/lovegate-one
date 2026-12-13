# Start a devnet as a recorded launch of this checkout:
#
#   sh scripts/devnet-launch.sh --publish   `just dev`: a new launch id; also
#                                           writes ../.env
#   sh scripts/devnet-launch.sh ID          `just test` (scripts/devnet-test.sh),
#                                           under the id it generated
#
# Run from devnet/ (no exec bit; see the interface contract) as the leader of
# a process group of its own: devnet/Justfile and devnet-test.sh start it with
# job control or setsid. It records itself as .devnet-launches/ID, a name no
# other launch uses, holding its process group and its start
# (scripts/proc-start.sh), then
# runs the yaci-devkit wrapper and stays the group's leader until the rest of
# it has exited, so the wrapper, yaci-cli and every component share the
# group and scripts/devnet-stop.sh stops this launch,
# checking it before every signal (see there for the one case that check
# cannot cover). The record is written by the leader itself, so it never exists
# without its launch. If it does not start, it leaves ID.refused instead; a
# caller cancels it by creating ID.cancel, which it checks after its record is
# in place, so a caller that finds no record finds the refusal instead.
set -eu

if [ "${1:-}" = --publish ]; then
  id="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
else
  id="${1:-}"
fi
case "$id" in
  *[!0-9a-f]* | '') echo "✗ No valid launch id; not starting the devnet."; exit 1 ;;
esac
mkdir -p .devnet-launches
rec=".devnet-launches/$id"
lock=.devnet-launches/start.lock
locked=""
release() { [ -z "$locked" ] || exec 9>&-; locked=""; }
refuse() {
  release
  : > "$rec.refused"
  echo "✗ $1"
  exit 1
}

[ "$(ps -o pgid= -p $$ | tr -d ' ')" = "$$" ] ||
  refuse "Not in a process group of its own, so 'just clean' could not stop this devnet; not starting it."
. scripts/proc-start.sh
started="$(start_of $$)"
[ -n "$started" ] || refuse "Could not read this launch's start time; not starting the devnet."

# YACI_NODE_PORT moves the devnet node off its default port (3001) on a
# machine where something else already listens there. It is passed as one
# argument; the wrapper hands yaci-cli its arguments, and a second word
# there would reach Spring above every setting below. Checked before a new
# `just dev` stops the running devnet, which a refusal leaves running.
case "${YACI_NODE_PORT:-}" in
  '') ;;
  0* | *[!0-9]* | ??????*) refuse "YACI_NODE_PORT must be a port number; not starting the devnet." ;;
  *) [ "$YACI_NODE_PORT" -le 65535 ] || refuse "YACI_NODE_PORT must be a port number; not starting the devnet." ;;
esac
# A new `just dev` replaces this checkout's running devnet, as the wrapper's
# own restart did when every launch shared one PID file; devnet-stop.sh
# stops it through its record, checking it is that launch first. This launch
# is not recorded yet, so it is not among them.
# Starts queue: each holds an exclusive lock on .devnet-launches/start.lock
# from before that stop until its own record is published, so a second start
# waits for the first to register, then replaces it in turn. The lock is
# flock(2)'s, taken by perl on this shell's descriptor 9 (sh has no flock and
# macOS no flock command): it belongs to the open file, so it stays held
# after perl exits, until this shell closes 9 or exits, a crash or Ctrl-C
# included, and the file itself is never removed.
if [ "${1:-}" = --publish ]; then
  command -v perl >/dev/null 2>&1 ||
    refuse "perl is not installed; it lets two starts of this checkout's devnet take turns. Not starting the devnet."
  # Tried in a subshell first: a failed redirection of exec would end this
  # shell before it could refuse.
  (: >> "$lock") 2>/dev/null || refuse "Could not open $lock; not starting the devnet."
  exec 9>> "$lock"
  locked=1
  # 0 once held; 2 on an error, which is not waiting.
  perl -e 'use Fcntl qw(:flock);
    open(my $fh, ">>&=", 9) or exit 2;
    exit 0 if flock($fh, LOCK_EX | LOCK_NB);
    exit 2 unless $!{EWOULDBLOCK};
    $| = 1;
    print "Waiting for another start of this devnet to finish ...\n";
    exit(flock($fh, LOCK_EX) ? 0 : 2);' ||
    refuse "Could not lock $lock; not starting the devnet."
  sh scripts/devnet-stop.sh || refuse "Could not stop this checkout's running devnet; not starting another."
fi
# Each launch keeps its own yaci-devkit PID file. The npm wrapper writes it
# as $HOME/.yaci-cli/yaci-cli.pid, kills whatever process it names when it
# starts, and deletes it when its yaci-cli closes, so a file two launches
# share lets one launch's start or stop act on the other's devnet. The
# wrapper therefore runs with HOME set to devnet/.devnet-home/ID, which this
# launch creates before it publishes its record, so a record always names a
# home its own launch made; no other launch, in this checkout or another, uses
# it, devnet-stop.sh removes it with the record, and a file a crash leaves
# there is never read again. The user's
# ~/.yaci-cli/devkit.properties still applies through a link.
#
# `just dev` runs yaci-cli on the user's own yaci-cli home, the real
# ~/.yaci-cli unless devkit.properties or YACI_CLI_HOME names another place,
# as `yaci-devkit up` does by itself. A test launch keeps yaci-cli's state
# to itself instead: yaci-cli force-kills every process named in its home's
# pids/*.pid when it starts and deletes those files, and `up` deletes and
# recreates local-clusters/default before it checks the node's port, so a
# test sharing the user's home killed, deleted and replaced the devnet kept
# there, even when its own start then failed. A test's yaci-cli home is
# $own_home/.yaci-cli, its pids and generated keys with it, and its cluster
# folder is /tmp/yaci-devnet-ID: the node's socket lives in the cluster
# folder, and a Unix socket's path is limited to 104 bytes on macOS (108 on
# Linux), too few under most checkouts. Both are made before the record is
# published and removed with it (devnet-stop.sh). Downloaded components stay
# shared, where the user's yaci-cli home keeps them.
real_home=$HOME
own_home="$(pwd)/.devnet-home/$id"
test_launch=""
[ "${1:-}" = --publish ] || test_launch=1
# The last value devkit.properties gives key $1, compared as plain text,
# read as Java reads a properties file, as yaci-cli does: logical lines
# joined at a trailing backslash, the key ending at the first unescaped =,
# : or blank, and \t, \n, \r, \f, \uXXXX (a UTF-16 pair of them as one
# character) and \<any> decoded in key and value, so `Application\ Support`
# names a folder with a space in it. Fails on a malformed \u escape
# anywhere in the file, which Java refuses, or a lone surrogate, which names
# no folder.
prop() {
  [ -r "$real_home/.yaci-cli/devkit.properties" ] || return 0
  K=$1 LC_ALL=C awk '
    function utf8(v) {
      if (v < 128) return sprintf("%c", v)
      if (v < 2048) return sprintf("%c%c", 192 + int(v / 64), 128 + v % 64)
      if (v < 65536) return sprintf("%c%c%c", 224 + int(v / 4096), 128 + int(v / 64) % 64, 128 + v % 64)
      return sprintf("%c%c%c%c", 240 + int(v / 262144), 128 + int(v / 4096) % 64, 128 + int(v / 64) % 64, 128 + v % 64)
    }
    # The code unit of the four hex digits at s[i], or -1.
    function unit(s, i,   h, v, j, d) {
      h = tolower(substr(s, i, 4))
      if (length(h) < 4) return -1
      v = 0
      for (j = 1; j <= 4; j++) {
        d = index("0123456789abcdef", substr(h, j, 1))
        if (d == 0) return -1
        v = v * 16 + d - 1
      }
      return v
    }
    function unescape(s,   out, i, n, c, v, w) {
      out = ""; n = length(s); i = 1
      while (i <= n) {
        c = substr(s, i, 1)
        if (c != "\\") { out = out c; i++; continue }
        c = substr(s, i + 1, 1); i += 2
        if (c == "t") out = out "\t"
        else if (c == "n") out = out "\n"
        else if (c == "r") out = out "\r"
        else if (c == "f") out = out "\f"
        else if (c == "u") {
          v = unit(s, i); i += 4
          if (v < 0 || (v >= 56320 && v < 57344)) { bad = 1; return "" }
          if (v >= 55296 && v < 56320) {
            w = (substr(s, i, 2) == "\\u") ? unit(s, i + 2) : -1
            if (w < 56320 || w >= 57344) { bad = 1; return "" }
            v = 65536 + (v - 55296) * 1024 + (w - 56320); i += 6
          }
          out = out utf8(v)
        } else out = out c
      }
      return out
    }
    function entry(s,   key, i, n, c, rest) {
      key = ""; n = length(s); i = 1
      while (i <= n) {
        c = substr(s, i, 1)
        if (c == "\\") { key = key substr(s, i, 2); i += 2; continue }
        if (c ~ /[=: \t\f]/) break
        key = key c; i++
      }
      rest = substr(s, i)
      sub(/^[ \t\f]*/, "", rest)
      if (rest ~ /^[=:]/) rest = substr(rest, 2)
      sub(/^[ \t\f]*/, "", rest)
      # Every entry is decoded: Java refuses a file with any malformed one.
      key = unescape(key); rest = unescape(rest)
      if (key == ENVIRON["K"]) found = rest
    }
    {
      line = $0
      sub(/\r$/, "", line)
      sub(/^[ \t\f]+/, "", line)
      if (joining) buf = buf line
      else {
        if (line == "" || line ~ /^[#!]/) next
        buf = line
      }
      joining = 0
      if (match(buf, /\\+$/) && RLENGTH % 2 == 1) { buf = substr(buf, 1, length(buf) - 1); joining = 1; next }
      entry(buf)
    }
    END { if (joining) entry(buf); if (bad) exit 2; printf "%s", found }
  ' "$real_home/.yaci-cli/devkit.properties"
}
# Every refusal comes before this launch makes anything, so it leaves only
# ID.refused, which the caller removes.

if [ -n "$test_launch" ]; then
  # Spring reads SPRING_APPLICATION_JSON (and its spellings) above every
  # environment variable this sets below, so it could still point yaci-cli
  # at the user's own cluster or PID files.
  if env | grep -q -i -E '^spring[._]application[._]json='; then
    refuse "SPRING_APPLICATION_JSON is set, and it could point the test's yaci-cli at your own cluster; unset it for 'just test'. Not starting the devnet."
  fi
  # $1 with each ${key} or ${key:default} in it replaced as Spring would
  # for these settings, so they keep naming the user's own downloads once
  # the test's yaci-cli home is its own: user.home is the account's home,
  # taken as the HOME this launch was started with; yaci.cli.home the
  # user's own yaci-cli home ($shared, once known); otherwise the
  # exported environment variable of that name or of its upper-case form
  # with . and - as _, then devkit.properties, then the default; never a
  # variable of this script's own. Fails, printing nothing, for a key none
  # of them gives. A value is resolved in turn.
  resolve() {
    rest=$1 out="" n=0
    while :; do
      case "$rest" in *'${'*'}'*) ;; *) break ;; esac
      n=$((n + 1))
      [ "$n" -le 20 ] || return 1
      out="$out${rest%%'${'*}"
      rest="${rest#*'${'}"
      # The placeholder up to its own closing brace, nested ones included,
      # so a default such as ${CACHE:${HOME}/downloads} stays whole.
      ph="" depth=1
      while [ -n "$rest" ]; do
        case "$rest" in
          '${'*) depth=$((depth + 1)) ph="$ph\${" rest="${rest#??}" ;;
          '}'*)
            depth=$((depth - 1))
            rest="${rest#?}"
            [ "$depth" -gt 0 ] || break
            ph="$ph}"
            ;;
          *) ph="$ph${rest%"${rest#?}"}" rest="${rest#?}" ;;
        esac
      done
      [ "$depth" -eq 0 ] || return 1
      key="${ph%%:*}" val="" found=""
      case "$key" in
        user.home) val=$real_home found=1 ;;
        yaci.cli.home) [ -z "${shared:-}" ] || { val=$shared; found=1; } ;;
      esac
      if [ -z "$found" ]; then
        for name in "$key" "$(printf '%s' "$key" | tr 'a-z.-' 'A-Z__')"; do
          case "$name" in '' | [0-9]* | *[!A-Za-z0-9_]*) continue ;; esac
          if val="$(printenv "$name")"; then found=1; break; fi
        done
      fi
      if [ -z "$found" ]; then
        val="$(prop "$key")" || return 1
        [ -z "$val" ] || found=1
      fi
      if [ -z "$found" ]; then
        case "$ph" in *:*) val="${ph#*:}" ;; *) return 1 ;; esac
      fi
      rest="$val$rest"
    done
    printf '%s' "$out$rest"
  }
  shared=""
  given="${YACI_CLI_HOME:-}"
  [ -n "$given" ] || given="$(prop yaci.cli.home)" ||
    refuse "Cannot read ~/.yaci-cli/devkit.properties: a \\u escape in it is malformed. Not starting the devnet."
  [ -n "$given" ] || given="$real_home/.yaci-cli"
  shared="$(resolve "$given")" ||
    refuse "Cannot resolve yaci.cli.home ($given); set YACI_CLI_HOME to the folder it names instead. Not starting the devnet."
  case "$shared" in
    /*) ;;
    *) refuse "yaci.cli.home must be an absolute path; not starting the devnet." ;;
  esac
  # Each component folder where yaci-cli would find it for the user's own
  # home: the caller's environment variable, else devkit.properties' setting,
  # else the folder under that home, resolved here because ${yaci.cli.home}
  # would otherwise name the test's home. $1 is the variable Spring reads
  # property $2 from, $3 the folder under the home. An environment variable
  # outranks devkit.properties.
  component() {
    eval "given=\${$1:-}"
    [ -n "$given" ] || given="$(prop "$2")" ||
      refuse "Cannot read ~/.yaci-cli/devkit.properties: a \\u escape in it is malformed. Not starting the devnet."
    [ -n "$given" ] || given="$shared/$3"
    value="$(resolve "$given")" ||
      refuse "Cannot resolve the folder $1 or $2 gives ($given); set $1 to the folder it names instead. Not starting the devnet."
    eval "$1=\$value"
    export "$1"
  }
  component CARDANO_NODE_FOLDER cardano.node.folder cardano-node
  component YACI_STORE_FOLDER yaci.store.folder components/store
  component OGMIOS_FOLDER ogmios.folder components/ogmios
  component KUPO_FOLDER kupo.folder components/kupo
  component YANO_FOLDER yano.folder components/yano
  component JRE_FOLDER jre.folder components/jre
fi
# Set once this launch has made it, never for a folder it did not make.
cluster=""
# Before the record is published, only the homes this launch made are its to
# undo.
unmake() {
  rm -rf "$own_home"
  [ -z "$cluster" ] || rm -rf "$cluster"
  refuse "$1"
}
# After it: removes the homes first, so a record whose homes are still there
# stays and the next clean retries.
gone() {
  { [ -z "$cluster" ] || rm -rf "$cluster"; } && rm -rf "$own_home" && rm -f "$rec"
  refuse "$1"
}
# mkdir without -p fails on a folder that is already there: a launch never
# adopts, or later removes, a home it did not make.
{ mkdir -p .devnet-home && mkdir "$own_home"; } ||
  refuse "Could not create $own_home, or it already exists; not starting the devnet."
mkdir "$own_home/.yaci-cli" || unmake "Could not create $own_home/.yaci-cli; not starting the devnet."
if [ -e "$real_home/.yaci-cli/devkit.properties" ]; then
  ln -s "$real_home/.yaci-cli/devkit.properties" "$own_home/.yaci-cli/devkit.properties" ||
    unmake "Could not link ~/.yaci-cli/devkit.properties into $own_home; not starting the devnet."
fi
if [ -n "$test_launch" ]; then
  # -m 700 and no -p: a folder already there, whoever made it, refuses.
  mkdir -m 700 "/tmp/yaci-devnet-$id" ||
    unmake "Could not create /tmp/yaci-devnet-$id, or it already exists; not starting the devnet."
  cluster="/tmp/yaci-devnet-$id"
  # yaci-cli writes Yaci Store's and Yano's generated config/application.properties
  # into their component folders, and Yaci Store, run there, its logs/, all
  # naming this test's cluster. Each always runs from a folder of its own in
  # the test's home, which links every downloaded entry of the user's folder
  # but those: $1 the user's folder, $2 the test's, the rest the names it
  # keeps to itself. What the user's folder lacks, or what cannot be read
  # there, yaci-cli downloads into the test's folder, and it goes with it.
  private_component() {
    src=$1 dst=$2
    shift 2
    # yaci-cli reads a relative folder from devnet/, where it runs; a link
    # is read from its own folder, so it names the absolute one.
    case "$src" in /*) ;; *) src="$(pwd)/$src" ;; esac
    mkdir -p "$dst" || return 1
    for e in "$src"/* "$src"/.[!.]* "$src"/..?*; do
      [ -e "$e" ] || [ -L "$e" ] || continue
      for keep in "$@"; do [ "${e##*/}" != "$keep" ] || continue 2; done
      ln -s "$e" "$dst/${e##*/}" || return 1
    done
  }
  store="$own_home/.yaci-cli/components/store"
  yano="$own_home/.yaci-cli/components/yano"
  private_component "$YACI_STORE_FOLDER" "$store" config logs &&
    private_component "$YANO_FOLDER" "$yano" config logs &&
    private_component "$YANO_FOLDER/config" "$yano/config" application.properties ||
    unmake "Could not link the downloaded Yaci Store or Yano into $own_home; not starting the devnet."
  YACI_STORE_FOLDER=$store
  YANO_FOLDER=$yano
fi
# A test launch's record names its cluster folder on a third line, so
# devnet-stop.sh removes that folder only for a launch that made it.
{ printf '%s\n%s\n' "$$" "$started" && { [ -z "$cluster" ] || printf '%s\n' "$cluster"; }; } > "$rec.$$.tmp" ||
  { rm -f "$rec.$$.tmp"; unmake "Could not write $rec.$$.tmp; not starting the devnet."; }
# ln, unlike mv, fails when the name is taken: one record per id.
if ! ln "$rec.$$.tmp" "$rec" 2>/dev/null; then
  rm -f "$rec.$$.tmp"
  rm -rf "$own_home"
  [ -z "$cluster" ] || rm -rf "$cluster"
  release
  echo "✗ Launch id $id is already in use; not starting the devnet."
  exit 1
fi
rm -f "$rec.$$.tmp"
release
if [ -e "$rec.cancel" ]; then
  gone "Cancelled before it started."
fi
if [ -z "$test_launch" ]; then
  if [ -z "${YACI_CLI_HOME:-}" ] &&
    ! grep -Eq '^[[:space:]]*yaci\.cli\.home([[:space:]=:]|$)' "$real_home/.yaci-cli/devkit.properties" 2>/dev/null; then
    YACI_CLI_HOME="$real_home/.yaci-cli"
    export YACI_CLI_HOME
  fi
else
  # These outrank the caller's environment and devkit.properties alike.
  YACI_CLI_HOME="$own_home/.yaci-cli"
  LOCAL_CLUSTER_HOME="$cluster"
  POOL_KEYS_HOME="$own_home/.yaci-cli/pool-keys"
  GENESIS_KEYS_HOME="$own_home/.yaci-cli/genesis-keys"
  export YACI_CLI_HOME LOCAL_CLUSTER_HOME POOL_KEYS_HOME GENESIS_KEYS_HOME
fi
if [ "${1:-}" = --publish ]; then
  node scripts/set-env.mjs
  echo "Starting Yaci DevKit devnet (Ctrl-C to stop) ..."
fi
export HOME="$own_home"
# This shell stays the group's leader until every other process in the group
# has exited. devnet-stop.sh confirms the group through its live leader; a
# component started after the stopper's last look, left behind once the
# leader had gone, would sit in a group it can no longer confirm, and it
# refuses to signal that. HUP (the terminal running `just dev` closing), INT
# and TERM are caught, not ignored, so the wrapper still gets them; when it
# ends, this shell ends what it left: TERM, then KILL for the whole group
# (this shell included) if anything is left after 10s.
trap : HUP INT TERM
r=0
if [ -n "${YACI_NODE_PORT:-}" ]; then
  yaci-devkit up --enable-yaci-store --port "$YACI_NODE_PORT" || r=$?
else
  yaci-devkit up --enable-yaci-store || r=$?
fi
kill -TERM 0 2>/dev/null || true
# Another member: not this shell, and not a child of it (the subshell a
# command substitution may leave for pgrep).
others() {
  for p in $(pgrep -g $$); do
    [ "$p" != $$ ] || continue
    pp="$(ps -o ppid= -p "$p" | tr -d ' ')"
    [ -z "$pp" ] || [ "$pp" = $$ ] || return 0
  done
  return 1
}
waited=0
while others; do
  [ "$waited" -lt 10 ] || kill -KILL 0
  sleep 1
  waited=$((waited + 1))
done
exit "$r"
