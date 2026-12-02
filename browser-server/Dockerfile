FROM mcr.microsoft.com/playwright:v1.52.0-jammy

# Install X11, x11vnc, xvfb, websockify for VNC streaming
# x11vnc and websockify live in the `universe` repo on Ubuntu Jammy — enable it,
# and retry apt-get update on transient mirror failures.
RUN sed -i 's/^#\s*\(deb.*universe\)/\1/' /etc/apt/sources.list && \
  for i in 1 2 3; do apt-get update && break || sleep 5; done && \
  apt-get install -y --no-install-recommends \
    x11vnc \
    xvfb \
    curl \
    ca-certificates \
    fonts-liberation \
    websockify \
    && rm -rf /var/lib/apt/lists/*

# noVNC client (serves vnc.html at port 6080) — downloaded with retries
RUN for i in 1 2 3; do \
    curl -fsSL https://github.com/novnc/noVNC/archive/refs/tags/v1.5.0.tar.gz | tar xz -C /opt --strip-components=1 && \
    mv /opt/noVNC-1.5.0 /opt/noVNC && \
    ln -s /opt/noVNC/vnc.html /opt/noVNC/index.html && \
    break; \
  done || echo "WARNING: noVNC download failed; container will start without web client"
RUN mkdir -p /home/user && chown -R user:user /home/user

# Stealth Chromium flags — hides automation fingerprints banks/site flaggers detect
ENV CHROME_FLAGS="--no-sandbox --disable-dev-shm-usage --disable-blink-features=AutomationControlled --disable-features=IsolateOrigins,site-per-process"

# noVNC listens on 6080 via websockify proxying x11vnc on 5900
EXPOSE 6080

USER user
WORKDIR /home/user

# Launch: Xvfb -> Chrome (headed, stealth flags) -> x11vnc -> websockify on 6080
# noVNC client files are mounted at /opt/noVNC from the host (see deploy step).
CMD sh -c '\
  Xvfb :99 -screen 0 1280x720x24 +extension RANDR & \
  sleep 2 && \
  DISPLAY=:99 google-chrome $CHROME_FLAGS --user-data-dir=$CHROME_PROFILE_DIR --remote-debugging-port=9222 --app=data:, & \
  sleep 3 && \
  x11vnc -display :99 -nopw -forever -shared -bg & \
  sleep 1 && \
  websockify --web /opt/noVNC --listen 6080 --vnc localhost:5900'