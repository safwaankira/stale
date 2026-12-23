FROM node:22-alpine
WORKDIR /app
COPY package.json server.js start.js ./
COPY lib ./lib
COPY data ./data
COPY public ./public
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
# Starts as root only to take over the volume, then drops to the node user (start.js).
CMD ["node", "start.js"]
