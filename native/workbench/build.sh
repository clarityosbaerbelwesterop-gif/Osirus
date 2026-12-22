#!/usr/bin/env bash
# Builds dist/workbench, the program the app puts into a Code workspace.
#
# The result is the same on every machine: pinned compiler and crates, the
# compiler's own linker, static musl, and no path of the building machine.
# CI builds it again and compares (.github/workflows/workbench.yml).
set -euo pipefail
cd "$(dirname "$0")"

target=x86_64-unknown-linux-musl
export RUSTFLAGS="-C linker=rust-lld -C linker-flavor=ld.lld -C target-feature=+crt-static \
--remap-path-prefix=$PWD=/workbench \
--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo \
--remap-path-prefix=$(rustc --print sysroot)=/rust"
cargo build --release --locked --target "$target" --target-dir "${1:-target}"
install -D -m 755 "${1:-target}/$target/release/workbench" "${2:-dist/workbench}"
sha256sum "${2:-dist/workbench}"
