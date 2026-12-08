FROM docker:27-cli
RUN apk add --no-cache git python3
COPY server.py apply.sh /app/
CMD ["python3", "/app/server.py"]
