# Dùng bản slim (Debian) thay vì alpine để bcrypt cài ổn định
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package*.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Chỉ start app. Migration và tạo DB user cho app (bank_app) là bước riêng: service `migrate`
# trong docker-compose.yml chạy xong rồi backend mới khởi động, nên container app không cần
# credential owner của DB.
CMD ["node", "dist/main"]
