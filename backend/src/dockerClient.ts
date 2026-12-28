import Dockerode from "dockerode";

/**
 * The backend's connection to the Docker daemon. One rule, one place:
 * index.ts builds a single client and hands it to DockerManager and the
 * browsers; the images:pins CLI builds its own the same way.
 *
 * docker-modem reads DOCKER_HOST from the environment ONLY when the caller
 * passes no connection options at all. A default of
 * `{ socketPath: "/var/run/docker.sock" }` would therefore silently shadow
 * DOCKER_HOST, which matters for the docker-socket-proxy deployment shape
 * (the overlay sets DOCKER_HOST=tcp://proxy:2375 and drops the bind mount).
 * So: DOCKER_HOST when present; otherwise the canonical Unix socket, so the
 * default docker-compose.yml stack works untouched.
 */
export function dockerClient(): Dockerode {
	return new Dockerode(
		process.env.DOCKER_HOST ? undefined : { socketPath: "/var/run/docker.sock" },
	);
}
