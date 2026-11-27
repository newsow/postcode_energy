FROM node:24-alpine AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/public public
COPY frontend/src src
RUN npm run build

FROM caddy:2.11-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --chmod=755 deploy/run-web.sh /usr/local/bin/postcode-web
COPY --from=build /app/dist /srv

CMD ["/usr/local/bin/postcode-web"]
