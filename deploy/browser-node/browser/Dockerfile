FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gnupg \
    wget \
    xvfb \
    openbox \
    x11vnc \
    novnc \
    websockify \
    supervisor \
    dbus-x11 \
    python3 \
    scrot \
    xdotool \
    fonts-noto-cjk \
    fonts-noto-color-emoji \
    fonts-liberation \
    libnss3 \
    libgbm1 \
    libasound2t64 \
    && rm -rf /var/lib/apt/lists/*

# Install official Google Chrome Stable (real user-grade browser, not testing/headless build)
RUN install -d -m 0755 /etc/apt/keyrings \
    && curl -fsSL https://dl.google.com/linux/linux_signing_key.pub \
       | gpg --dearmor -o /etc/apt/keyrings/google-chrome.gpg \
    && echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
       > /etc/apt/sources.list.d/google-chrome.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends google-chrome-stable \
    && rm -rf /var/lib/apt/lists/*

# Create non-root browser user
RUN useradd -m -s /bin/bash browser \
    && mkdir -p /data/chrome-profile /etc/opt/chrome/policies/managed /var/log/supervisor /home/browser/.vnc \
    && chown -R browser:browser /data/chrome-profile /home/browser

COPY supervisord.conf /etc/supervisor/conf.d/duoflow-browser.conf
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

EXPOSE 6080

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
