#!/bin/bash
# be-docker.sh start|stop|crash — the backend of a lab-st.sh lab (MODE=docker of faults.mjs).
# stop = SIGTERM (docker stop, 30 s grace), crash = SIGKILL (docker kill).
LAB_NAME=${LAB_NAME:-acplab}
PORT=${PORT:-3101}
case $1 in
start)
	docker start "$LAB_NAME-backend" >/dev/null
	for _ in $(seq 120); do curl -fsS -o /dev/null "http://127.0.0.1:$PORT/api/auth/status" && exit 0; sleep 1; done
	echo "backend not up" >&2; exit 1 ;;
stop) docker stop -t 30 "$LAB_NAME-backend" >/dev/null ;;
crash) docker kill "$LAB_NAME-backend" >/dev/null ;;
*) echo "usage: $0 start|stop|crash" >&2; exit 2 ;;
esac
