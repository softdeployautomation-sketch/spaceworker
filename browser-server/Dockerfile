FROM mcr.microsoft.com/playwright:v1.52.0-jammy

ENV DEBIAN_FRONTEND=noninteractive

# Install X11, x11vnc, xvfb, websockify for VNC streaming
# x11vnc and websockify live in the `universe` repo on Ubuntu Jammy — enable it,
# and retry apt-get update on transient mirror failures.
RUN sed -i 's/^#\s*\(deb.*universe\)/\1/' /etc/apt/sources.list && \
  for i in 1 2 3; do apt-get update && break || sleep 5; done && \
  apt-get install -y --no-install-recommends \
    x11vnc \
    xvfb \
    fluxbox \
    curl \
    ca-certificates \
    fonts-liberation \
    websockify \
    novnc \
    && rm -rf /var/lib/apt/lists/*

# noVNC client — installed via apt package (provides /usr/share/novnc/vnc.html)
# Removed COPY noVNC /opt/noVNC — directory doesn't exist in build context
# Chrome profile directory (mounted over by docker run -v)
ENV CHROME_PROFILE_DIR=/home/user/chrome-profile
# Playwright Chromium binary location
ENV CHROME_BIN=/ms-playwright/chromium-1169/chrome-linux/chrome
# X display — Chrome must connect to Xvfb on :99
ENV DISPLAY=:99
RUN mkdir -p /home/user && chown -R root:root /home/user

# Stealth Chromium flags — hides automation fingerprints banks/site flaggers detect
# --disable-gpu is REQUIRED on Xvfb (no hardware acceleration) or Chrome GPU process crashes -> black screen
ENV CHROME_FLAGS="--no-sandbox --disable-dev-shm-usage --disable-blink-features=AutomationControlled --disable-gpu --disable-software-rasterizer --disable-features=IsolateOrigins,site-per-process --window-size=1280,720"

# noVNC listens on 6080 via websockify proxying x11vnc on 5900
EXPOSE 6080

WORKDIR /home/user

# Launch: Xvfb -> Fluxbox -> Chrome -> x11vnc -> websockify on 6080
# noVNC served from /usr/share/novnc (apt package)
CMD sh -c '\
  unset WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS && \
  rm -f /tmp/.X99-lock /tmp/.X11-unix/X99 && \
  mkdir -p $CHROME_PROFILE_DIR && \
  Xvfb :99 -screen 0 1280x720x24 +extension RANDR & \
  sleep 1 && \
  DISPLAY=:99 fluxbox & \
  sleep 2 && \
  DISPLAY=:99 $CHROME_BIN $CHROME_FLAGS --user-data-dir=$CHROME_PROFILE_DIR --remote-debugging-port=9222 & \
  sleep 3 && \
  x11vnc -display :99 -nopw -forever -shared -bg & \
  sleep 1 && \
  websockify --web /usr/share/novnc 6080 localhost:5900 & \\
  wait'