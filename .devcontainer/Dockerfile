FROM mcr.microsoft.com/devcontainers/javascript-node:1-22-bookworm

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

ENV DEBIAN_FRONTEND=noninteractive
ENV PATH="/usr/local/bin:${PATH}"
ENV WRANGLER_SEND_METRICS=false
ENV STRIPE_CLI_TELEMETRY_OPTOUT=1

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential \
    ca-certificates \
    curl \
    git \
    gnupg \
    pkg-config \
    python3 \
    sqlite3 \
    unzip \
  && rm -rf /var/lib/apt/lists/*

# Bun ships as a single Linux executable; install it globally for all container users.
RUN curl -fsSL https://bun.com/install | BUN_INSTALL=/usr/local bash \
  && bun --version

# Stripe publishes an official Debian/Ubuntu apt repository for the Stripe CLI.
RUN install -m 0755 -d /etc/apt/keyrings \
  && curl -fsSL https://packages.stripe.dev/api/security/keypair/stripe-cli-gpg/public \
    | gpg --dearmor -o /etc/apt/keyrings/stripe.gpg \
  && echo "deb [signed-by=/etc/apt/keyrings/stripe.gpg] https://packages.stripe.dev/stripe-cli-debian-local stable main" \
    > /etc/apt/sources.list.d/stripe.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends stripe \
  && rm -rf /var/lib/apt/lists/*

# Match the Worker repo's current Wrangler line so local D1/workerd behavior is stable.
RUN npm install -g wrangler@4.6.0 \
  && node --version \
  && npm --version \
  && wrangler --version \
  && stripe --version \
  && sqlite3 --version
