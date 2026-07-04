.PHONY: build serve

build:
	node scripts/build.js

serve: build
	python3 -m http.server 8088 --bind 127.0.0.1
