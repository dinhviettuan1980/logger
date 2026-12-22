FROM node:20-alpine
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY sdks/ /app/sdks/
ENV HOST=0.0.0.0 PORT=8060
EXPOSE 8060
CMD ["node", "src/index.js"]
