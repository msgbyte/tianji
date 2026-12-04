#!/bin/sh

export TOKIO_WORKER_THREADS="${TOKIO_WORKER_THREADS:-4}"
export UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-4}"

cd ./src/server || exit 1

(
  ./node_modules/.bin/prisma migrate deploy &&
    node ./dist/src/server/clickhouse/scripts/apply.js &&
    NODE_ENV=production exec node ./dist/src/server/main.js
) &
server_pid=$!

(
  sleep 10
  exec /usr/local/bin/tianji-reporter --url "http://localhost:12345" --workspace "clnzoxcy10001vy2ohi4obbi0" --name "tianji-container" --silent > /dev/null
) &
reporter_pid=$!

# Wait for Node to drain active gateway responses before PID 1 exits.
shutdown() {
  trap '' TERM INT
  kill -TERM "$server_pid" 2>/dev/null
  kill -TERM "$reporter_pid" 2>/dev/null
  wait "$server_pid"
  exit $?
}
trap shutdown TERM INT

# Wait specifically for the server process; BusyBox ash `wait -n` in PID 1
# exits early when reparented orphan grandchildren (e.g. from prisma/tsx) terminate.
wait "$server_pid"
status=$?
kill -TERM "$reporter_pid" 2>/dev/null
exit "$status"
