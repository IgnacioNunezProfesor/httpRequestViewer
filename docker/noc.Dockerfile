FROM python:3.12-alpine

WORKDIR /app
COPY scripts/noc_server.py scripts/http_server.py /app/

EXPOSE 8765 8766 8081
