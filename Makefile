.PHONY: setup up down seed check logs
setup:
	docker build -t flare-server .
	docker run --rm --user "$$(id -u):$$(id -g)" -v "$(CURDIR):/work" -w /work flare-server setup
up:
	docker compose up --build -d --wait
down:
	docker compose down
seed:
	docker compose exec flare-server /usr/local/bin/flare-server seed
check:
	bash scripts/checkpoint.sh
logs:
	docker compose logs -f --tail 100
