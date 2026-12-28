#!/usr/bin/env bash
# Synthetic data only. The harness speaks TCP and never opens a database.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
mkdir -p build
work=$(mktemp -d build/run.XXXXXXXX)
declare -A pid port
cleanup() {
    for p in "${pid[@]}"; do kill "$p" 2>/dev/null || true; wait "$p" 2>/dev/null || true; done
    rm -rf -- "$work"
}
trap cleanup EXIT
fixture=local
start() {
    local node=$1 i
    : > "$work/$node.port"
    build/proof6 "$node" "$work/$fixture-$node.db" > "$work/$node.port" &
    pid[$node]=$!
    for ((i=0; i<500; i++)); do
        if read -r "port[$node]" < "$work/$node.port"; then return; fi
        kill -0 "${pid[$node]}" || return 1
        sleep 0.01
    done
    echo "startup timeout" >&2
    exit 1
}
call() {
    local fd result
    exec {fd}<>"/dev/tcp/127.0.0.1/${port[$1]}"
    printf '%s\n' "$2" >&"$fd"
    IFS= read -rt 5 -u "$fd" result
    exec {fd}>&-
    printf '%s\n' "$result"
}
expect() {
    local got
    got=$(call "$1" "$2")
    if [[ $got != "$3" ]]; then echo "$1 $2: wanted $3, got $got" >&2; exit 1; fi
}
start A
start B
[[ ${port[A]} != "${port[B]}" ]]
expect A 'task HOM-39 seed' 'stored A:1'
expect B "pull ${port[A]}" 'received 1'
# Partition: no peer exchange. Both append to the same task and reuse a number.
expect A 'task HOM-40 red' 'stored A:2'
expect B 'task HOM-40 blue' 'stored B:1'
expect A 'comment A:1 first' 'stored A:3'
expect B 'comment A:1 second' 'stored B:2'
expect A 'answer def merge' 'refused A:4'
expect B 'answer abc hold' 'pending B:3'
expect A 'answer abc merge' 'accepted A:6'
before=$(call A dump)
other=$(call B dump)
[[ "$before" != "$other" ]]
jq -e '.winner == "open" and .keys == ["HOM-39","HOM-40"]' <<< "$other" >/dev/null
echo 'Partition: two HOM-40s, two comments, stale SHA refused, B pending, A accepted'

# Wait for the receiver to confirm an open transaction before killing it.
exec {cut}<>"/dev/tcp/127.0.0.1/${port[A]}"
printf 'cut %s\n' "${port[B]}" >&"$cut"
IFS= read -rt 5 -u "$cut" state
[[ "$state" == uncommitted ]]
kill -KILL "${pid[A]}"
status=0
wait "${pid[A]}" 2>/dev/null || status=$?
[[ $status == 137 ]]
unset 'pid[A]'
exec {cut}>&-
start A
expect A dump "$before"
echo 'SIGKILL: committed state and winner intact, partial batch rolled back'

expect A "pull ${port[B]}" 'received 3'
expect B "pull ${port[A]}" 'received 7'
expect A "pull ${port[B]}" 'received 0'
expect B "pull ${port[A]}" 'received 0'
snapshot=$(call A dump)
expect B dump "$snapshot"
jq -e '
  .integrity == "ok" and .winner == "A:6" and
  .keys == ["HOM-39","HOM-40@A:2","HOM-40@B:1"] and
  ([.ops[] | select(.kind=="task") | .value] == ["seed","red","blue"]) and
  ([.ops[] | select(.kind=="comment" and .target=="A:1") | .value] == ["first","second"]) and
  ([.ops[] | select(.kind=="accepted") | [.target,.value]] == [["A:6","merge"]]) and
  ([.ops[] | select(.kind=="refused") | .target] == ["A:4","B:3"])' <<< "$snapshot" >/dev/null
echo 'Equal ordered logs, keys and decision after retry; integrity ok on both; replay empty'
# Fresh fixture. A remote answer can also win before a later local one.
for node in A B; do
    kill "${pid[$node]}"
    wait "${pid[$node]}" 2>/dev/null || true
    unset 'pid[$node]'
done
fixture=remote
start A
start B
expect B 'answer abc merge' 'pending B:1'
expect A "pull ${port[B]}" 'received 1'
expect A 'answer abc hold' 'refused A:2'
expect B "pull ${port[A]}" 'received 3'
snapshot=$(call B dump)
expect A dump "$snapshot"
jq -e '.integrity == "ok" and .winner == "B:1" and
       ([.ops[] | select(.kind=="accepted") | .target] == ["B:1"])' <<< "$snapshot" >/dev/null
echo 'Remote answer won at A; later local answer refused'
# Advance a synthetic day per write, keeping B offline. No host clock changes.
expect A 'task HOM-41 original' 'stored A:4'
expect B "pull ${port[A]}" 'received 1'
for day in {1..31}; do
    expect A "edit A:4 day-$day $day" "stored A:$((day+4))"
done
expect B 'edit A:4 skewed 9000' 'stored B:2'
expect B 'delete A:4 tombstone -90' 'stored B:3'
expect A "pull ${port[B]}" 'received 2'
expect B "pull ${port[A]}" 'received 31'
snapshot=$(call B dump)
expect A dump "$snapshot"
jq -e '.active == ["A:35","B:3"] and
       ([.ops[] | select(.kind=="edit")] | length) == 32 and
       (.ops[-1] | .day == -90 and .kind == "delete")' <<< "$snapshot" >/dev/null
# B explicitly restores after observing both conflicting versions.
expect B 'edit A:4 restored -91' 'stored B:4'
expect A "pull ${port[B]}" 'received 1'
snapshot=$(call A dump)
expect B dump "$snapshot"
jq -e '.active == ["B:4"] and .integrity == "ok" and
       ([.ops[] | select(.kind=="delete")] | length) == 1' <<< "$snapshot" >/dev/null
echo '31 simulated days: skewed clock ignored, concurrent delete and edit retained, restore converged'
expect A 'edit A:4 left 32' 'stored A:36'
expect B 'edit A:4 right -92' 'stored B:5'
expect B "pull ${port[A]}" 'received 1'
expect A "pull ${port[B]}" 'received 1'
snapshot=$(call A dump)
expect B dump "$snapshot"
jq -e '.active == ["A:36","B:5"]' <<< "$snapshot" >/dev/null
echo 'Concurrent edits of the same field retain both values'
timeout 5 build/proof6 whois
