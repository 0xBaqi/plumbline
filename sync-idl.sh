#!/usr/bin/env bash
# After `anchor build` (and `anchor keys sync`), copy the fresh IDL into the frontend.
set -euo pipefail
cp target/idl/milestone_escrow.json app/src/idl.json
echo "IDL synced to app/src/idl.json (program $(grep -m1 '"address"' app/src/idl.json))"
