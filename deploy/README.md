# Self-hosted deployment

This static Nginx image serves the production primary build at `/demos/city/`. The container listens on port 8080 and joins the existing external Docker network named `web`, where the host reverse proxy can route that path. The Compose file does not publish a host port and does not create or change the shared network.

Build the artifact before building the image:

```sh
pnpm install --frozen-lockfile
pnpm build:primary
docker compose build city
```

In a host stack that already has the `web` network, start the service with:

```sh
docker compose up -d city
docker compose ps
```

The health check requests `/demos/city/`. If testing without the shared reverse-proxy network, build the image and run it with a local-only port mapping:

```sh
docker run --rm --name forge-ecs-city -p 127.0.0.1:8080:8080 forge-ecs-city:local
```

Then open `http://127.0.0.1:8080/demos/city/`.

The image only contains the previously built static files and Nginx configuration. These instructions describe a local deployment context. They do not publish, push, or deploy the service.
