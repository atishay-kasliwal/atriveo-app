#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
checks_dir=$(mktemp -d)
trap 'rm -rf "$checks_dir"' EXIT
swiftc Atriveo/Shared/WidgetModels.swift Tests/WidgetModelsTests.swift -o "$checks_dir/model-checks"
"$checks_dir/model-checks"
