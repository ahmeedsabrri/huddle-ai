# ─────────────────────────────────────────────────────────────────────
#  Huddle — Makefile
#  Run `make` to see every command.
# ─────────────────────────────────────────────────────────────────────

COMPOSE     := docker compose
COMPOSE_DEV := docker compose -f docker-compose.yml -f docker-compose.dev.yml
API         := $(COMPOSE) exec api
PORT        := $(or $(shell grep -E '^NGINX_PORT=' .env 2>/dev/null | cut -d= -f2),8080)

.DEFAULT_GOAL := help
.PHONY: help env up dev build rebuild down restart logs ps migrate migration seed \
        shell dbshell test lint format reset-db clean

help: ## Show this help
	@echo "Huddle — make targets:"
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

env: ## Create .env from .env.example with random secrets (only if missing)
	@test -f .env || ( \
		sed -e "s|change-me-to-a-long-random-string|$$(openssl rand -hex 32)|" \
		    -e "s|change-me-room-secret|$$(openssl rand -hex 32)|" .env.example > .env && \
		echo "Created .env" )

# ── Lifecycle ────────────────────────────────────────────────────────
up: env ## Build and start the full stack
	$(COMPOSE) up -d --build
	@printf "\n  Huddle is running → http://localhost:$(PORT)\n\n"

dev: env ## Start with hot reload (uvicorn --reload, next dev, tsx watch)
	$(COMPOSE_DEV) up --build

build: env ## Build all images
	$(COMPOSE) build

rebuild: env ## Rebuild all images without cache
	$(COMPOSE) build --no-cache

down: ## Stop all services
	$(COMPOSE) down

restart: down up ## Restart the stack

logs: ## Follow logs (one service: make logs s=worker)
	$(COMPOSE) logs -f $(s)

ps: ## List services
	$(COMPOSE) ps

# ── Backend ──────────────────────────────────────────────────────────
migrate: ## Apply database migrations
	$(API) alembic upgrade head

migration: ## Create a migration from model changes (make migration m="add x")
	$(API) alembic revision --autogenerate -m "$(m)"

seed: ## Create the demo user and a finished demo meeting (transcript + AI summary)
	$(API) python -m app.cli seed

shell: ## Python shell inside the API container
	$(API) python

dbshell: ## psql shell
	$(COMPOSE) exec db sh -c 'psql -U $$POSTGRES_USER -d $$POSTGRES_DB'

# ── Quality ──────────────────────────────────────────────────────────
test: ## Run the backend test suite
	$(COMPOSE) run --rm -e AI_PROVIDER=fake -e RUN_MIGRATIONS=0 api pytest -q

lint: ## ruff (backend) + tsc (sfu, frontend)
	$(COMPOSE) run --rm --no-deps -e RUN_MIGRATIONS=0 api ruff check .
	docker run --rm -v $(CURDIR)/sfu:/app -v /app/node_modules -w /app node:22-alpine \
		sh -c "npm ci --silent --ignore-scripts && npx tsc --noEmit"
	docker run --rm -v $(CURDIR)/frontend:/app -v /app/node_modules -w /app node:22-alpine \
		sh -c "npm ci --silent && npx tsc --noEmit --incremental false"

format: ## Auto-format backend code
	$(COMPOSE) run --rm --no-deps -e RUN_MIGRATIONS=0 api ruff format .

# ── Danger zone ──────────────────────────────────────────────────────
reset-db: ## Recreate the database (e.g. after changing EMBEDDING_DIM)
	$(COMPOSE) down
	docker volume rm $(notdir $(CURDIR))_pgdata 2>/dev/null || true
	$(MAKE) up

clean: ## Stop everything and delete all volumes (data is lost)
	$(COMPOSE) down -v --remove-orphans
