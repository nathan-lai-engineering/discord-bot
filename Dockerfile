# Build stage: compile native modules (opus, sodium, opusscript)
FROM node:22-slim AS builder

RUN apt-get update && apt-get install -y \
    python3 \
    make \
    g++ \
    libtool \
    autoconf \
    automake \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

# Runtime stage
FROM node:22-slim

ENV NODE_ENV=production
# system ffmpeg, the static one from ffmpeg-static segfaults on network streams in this image
ENV FFMPEG_PATH=/usr/bin/ffmpeg
RUN apt-get update && apt-get install -y ffmpeg --no-install-recommends && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY . .

# Run as non-root (node user ships with the base image)
USER node

CMD ["node", "bot.js"]
