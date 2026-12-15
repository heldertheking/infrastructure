FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates ripgrep \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g @anthropic-ai/claude-code \
    && npm cache clean --force
# Antigravity CLI (agy): vendor install script, binary is not on npm
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir /opt/agy \
    && ln -s "$(find /opt/agy -type f -name agy | head -1)" /usr/local/bin/agy \
    && agy --version \
    && apt-get purge -y curl && rm -rf /var/lib/apt/lists/*
# uid 1000 (the stock "node" user); required because claude refuses --dangerously-skip-permissions as root
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh
USER 1000:1000
ENV HOME=/home/agent
WORKDIR /work
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
