#!/bin/sh
# Builds native/diffcore.node: one N-API 8 module, AVX2 + BMI2, stripped.
set -e
here=$(cd "$(dirname "$0")" && pwd)
g++ -O3 -mavx2 -mbmi -mbmi2 -mpopcnt -fPIC -shared -std=c++17 -fno-exceptions -fno-rtti \
  -I/usr/include/node -o "$here/diffcore.node" "$here/diffcore.cpp"
strip "$here/diffcore.node"
echo "diffcore.node $(wc -c < "$here/diffcore.node") bytes"
