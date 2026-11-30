# 独立抢机执行器镜像（零依赖，只需要 Node.js 运行时）
FROM node:20-alpine
WORKDIR /app
COPY standalone/executor.mjs standalone/package.json ./
# config.json 通过 docker-compose 的卷挂载进来，不打进镜像
ENV EXECUTOR_CONFIG=/app/data/config.json
ENV EXECUTOR_DATA_DIR=/app/data
CMD ["node", "executor.mjs"]
