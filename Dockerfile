FROM rust:1.99.1-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY migrations migrations
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -p flare-server && \
    cp target/release/flare-server /flare-server

FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=build /flare-server /usr/local/bin/flare-server
ENV NODE_ENV=production
EXPOSE 4000 2525 2587
USER nonroot
ENTRYPOINT ["/usr/local/bin/flare-server"]
CMD ["serve"]
