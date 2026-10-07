# QUANTUM: one command per job. Ports: web 8511, API 8510, Postgres 55510, mail sink 8512.
.PHONY: dev seed test e2e load-test reset build typecheck openapi record wasm bench

dev:        ## full stack in Docker: web, API, Postgres, mail sink, OpenTelemetry collector, generator
	docker compose up --build -d --wait
	@echo "web http://localhost:8511  api http://localhost:8510/openapi.json  mail http://localhost:8512"

seed:       ## regenerate the reference/noise/hardware fixtures, then reseed the database (owner connection)
	node data/simulators/generate.ts
	node apps/api/src/migrate.ts && node apps/api/src/seed.ts --reset

test:       ## unit tests (coverage >= 85% on domain logic) + API contract tests against a throwaway Postgres
	docker compose --profile test run --rm --build test

e2e:        ## Playwright against the static export (needs Google Chrome installed)
	node scripts/copy-assets.ts && npm run build -w @quantum/web
	npx playwright test

load-test:  ## concurrent simulate + read traffic against a running API (start it with RATE_LIMIT=1000000)
	node tests/performance/load.ts http://127.0.0.1:8510 32 10

reset:      ## drop all data and reseed
	docker compose down -v
	docker compose up --build -d --wait

build:      ## static export for GitHub Pages (base path = the projects site)
	NEXT_PUBLIC_BASE_PATH=/projects/quantum-circuit-lab/demo npm run build -w @quantum/web

typecheck:
	npx tsc -p . && (cd apps/web && npx tsc --noEmit -p .)

openapi:    ## write docs/openapi.json from the running route schemas
	node -e "import('./apps/api/src/server.ts').then(async (m) => { const app = await m.build({ logger: false, mail: null, queue: false }); await app.ready(); require('fs').writeFileSync('docs/openapi.json', JSON.stringify(app.swagger(), null, 1)); await app.close(); process.exit(0); })"

record:     ## 2-4 minute narrated-by-captions demo recording (Playwright video -> docs/demo.mp4)
	node scripts/record-demo.ts

wasm:       ## rebuild the Rust state-vector kernel (needs rustup with the wasm32-unknown-unknown target)
	cd kernels/statevector && cargo build --release --target wasm32-unknown-unknown
	cp kernels/statevector/target/wasm32-unknown-unknown/release/statevector.wasm packages/domain/wasm/

bench:      ## TypeScript vs Rust/WASM kernel by qubit count -> docs/benchmark.json
	node scripts/bench.ts > docs/benchmark.json
