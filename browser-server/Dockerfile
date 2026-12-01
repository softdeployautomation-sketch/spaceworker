FROM mcr.microsoft.com/playwright:v1.52.0-jammy

# Install X11, x11vnc, xvfb for VNC; noVNC downloaded from GitHub
# x11vnc lives in the `universe` repo on Ubuntu Jammy — enable it, and retry
# apt-get update on transient mirror failures (GitHub Actions runners hit this).
RUN sed -i 's/^#\s*\(deb.*universe\)/\1/' /etc/apt/sources.list && \
  for i in 1 2 3; do apt-get update && break || sleep 5; done && \
  apt-get install -y --no-install-recommends \
    x11vnc \
    xvfb \
    curl \
    ca-certificates \
    fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

# noVNC client (serves vnc.html at port 6080)
RUN mkdir -p /opt/noVNC && \
    curl -sL https://github.com/novnc/noVNC/archive/refs/tags/v1.5.0.tar.gz | tar xz -C /opt/noVNC --strip-components=1 && \
    ln -s /opt/noVNC/vnc.html /opt/noVNC/index.html

# Chrome profile directory (mounted over by docker run -v)
ENV CHROME_PROFILE_DIR=/home/user/chrome-profile
RUN mkdir -p /home/user && chown -R user:user /home/user

# Stealth Chromium flags — hides automation fingerprints banks/site flaggers detect
ENV CHROME_FLAGS="--no-sandbox --disable-dev-shm-usage --disable-blink-features=AutomationControlled --disable-features=IsolateOrigins,site-per-process"

# noVNC listens on 6080; websockify proxies to x11vnc on 5900
EXPOSE 6080

USER user
WORKDIR /home/user

# Launch: Xvfb -> Chrome (headed, stealth flags) -> x11vnc -> websockify/noVNC on 6080
CMD sh -c '\
  Xvfb :99 -screen 0 1280x720x24 +extension RANDR & \
  sleep 2 && \
  DISPLAY=:99 google-chrome $CHROME_FLAGS --user-data-dir=$CHROME_PROFILE_DIR --remote-debugging-port=9222 --app=data:, & \
  sleep 3 && \
  x11vnc -display :99 -nopw -forever -shared -bg & \
  sleep 1 && \
  /opt/noVNC/utils/novnc_proxy --listen 6080 --vnc localhost:5900'