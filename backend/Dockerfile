FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY src ./src
COPY install ./install
RUN npm run build:daemon
# The image already contains the daemon. Only source checkouts need npm's prestart build.
CMD ["npm", "--ignore-scripts", "start", "--silent"]
