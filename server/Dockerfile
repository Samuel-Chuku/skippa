FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
ENV DB_PATH=/data/skippa.db
VOLUME ["/data"]
CMD ["node", "src/main.ts"]
