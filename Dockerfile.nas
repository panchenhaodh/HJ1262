FROM node:24-bookworm-slim
WORKDIR /app
COPY server.mjs nas.mjs init-nas.mjs package.json ./
COPY lib ./lib
COPY public ./public
RUN mkdir -p /app/data /app/private && chown node:node /app/data /app/private && chmod 700 /app/data /app/private
USER node
ENV LAB_DOCKER=1 TZ=Asia/Shanghai
EXPOSE 18080 18443
CMD ["node","nas.mjs"]
