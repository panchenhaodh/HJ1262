FROM node:24-bookworm-slim
WORKDIR /app
COPY server.mjs package.json ./
COPY lib ./lib
COPY public ./public
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV LAB_DOCKER=1
EXPOSE 8080-8086
CMD ["node", "server.mjs"]
