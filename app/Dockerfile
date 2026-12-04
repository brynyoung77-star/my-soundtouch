FROM node:22-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY . .
ENV DATA_DIR=/data
VOLUME /data
EXPOSE 8095
CMD ["node", "server.js"]
