#!/bin/sh
set -eu
exec 3>>/run/media/worker.lock
flock -n -E 75 3
export MEDIA_WORKER_LOCK=1
exec "$@"
