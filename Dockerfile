# syntax=docker/dockerfile:1
# QRdrop: one small image with the signaling server and the built web app.

# ---- web app ----------------------------------------------------------------
FROM node:24-slim AS web
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY apps/web apps/web
# Your public URL, for canonical links, the sitemap and social previews (SEO), e.g.
#   docker build --build-arg QRDROP_SITE_URL=https://your.domain .
# Without it the build warns and those links point at http://localhost:8787.
ARG QRDROP_SITE_URL
ENV QRDROP_SITE_URL=$QRDROP_SITE_URL
RUN pnpm --filter @qrdrop/web build \
 && find apps/web/dist -name '*.map' -delete

# ---- server: a fully static (musl) binary, so the runtime image needs no libc ----
FROM rust:1-alpine AS server
RUN apk add --no-cache musl-dev
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN cargo build --release -p qrdrop-server

# ---- runtime ----------------------------------------------------------------
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=server /src/target/release/qrdrop-server /app/qrdrop-server
COPY --from=web /src/apps/web/dist /app/web
ENV QRDROP_ADDR=0.0.0.0:8080 \
    QRDROP_STATIC_DIR=/app/web \
    RUST_LOG=info
EXPOSE 8080
USER nonroot
ENTRYPOINT ["/app/qrdrop-server"]
