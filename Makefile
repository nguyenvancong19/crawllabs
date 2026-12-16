.PHONY: help install dev-up dev-down migrate api worker longlist admin local-ui local-e2e local-real web-dev test lint typecheck openapi openapi-check check

help:
	@grep -E '^[a-z0-9-]+:' Makefile | cut -d: -f1 | sort

install:        ## Cài dependency cho toàn workspace (pnpm)
	pnpm install

dev-up:         ## PostgreSQL + MinIO cho phát triển
	docker compose -f deploy/compose.dev.yml up -d

dev-down:
	docker compose -f deploy/compose.dev.yml down

migrate:        ## Áp migration SQL còn thiếu vào DATABASE_URL
	pnpm --filter @sourcinghub/db migrate

api:            ## API Fastify (watch) tại :8000
	pnpm --filter @sourcinghub/api dev

worker:         ## graphile-worker: keyword wave, discover, fetch, render, upload
	pnpm --filter @sourcinghub/worker start

longlist:       ## CSV longlist thô của một run: make longlist RUN=12 OUT=run12.csv
	pnpm --filter @sourcinghub/worker longlist $(RUN) $(abspath $(OUT))

admin:          ## CLI vận hành: make admin ARGS="help" (doctor, secret, config, run, export)
	@pnpm --silent --filter @sourcinghub/worker admin $(ARGS)

local-ui:       ## Worker + API + web thật, mở http://localhost:5180 (cấu hình + theo dõi trên giao diện)
	./scripts/local-test.sh ui

local-e2e:      ## Test E2E với SERP/LLM/website giả (miễn phí) → Excel mẫu ở data/local-test/
	./scripts/local-test.sh e2e

local-real:     ## Chạy thật từ đầu tới Excel: make local-real ARGS="--brands estee_lauder,lancome --sources baidu"
	./scripts/local-test.sh real $(ARGS)

web-dev:
	pnpm --filter sourcinghub-web dev

test:
	pnpm test

lint:
	pnpm lint

typecheck:
	pnpm typecheck

openapi:        ## Sinh web/src/api/openapi.json từ @sourcinghub/contracts rồi chạy codegen web
	pnpm openapi

openapi-check:  ## Fail nếu openapi.json lệch với hợp đồng
	pnpm --filter @sourcinghub/api openapi:check

check:          ## typecheck + lint + test + openapi-check
	pnpm check
