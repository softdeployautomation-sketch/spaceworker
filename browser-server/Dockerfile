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
    fonts-dejavu-core \
    fonts-noto-core \
    locales \
    tzdata \
    websockify \
    novnc \
    xclip \
    xdotool \
    gnupg \
    && rm -rf /var/lib/apt/lists/*

# Real, branded Google Chrome — NOT the Playwright "Chrome for Testing" build.
# Chrome for Testing reports `Chromium` in navigator.userAgentData.brands and
# the Sec-CH-UA header while its UA string still says Chrome/...; Akamai (which
# fronts login.xfinity.com) treats that brand/UA mismatch as automation. Branded
# Chrome reports `Google Chrome` and is self-consistent.
RUN curl -fsSL https://dl.google.com/linux/linux_signing_key.pub \
      | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
  && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
       > /etc/apt/sources.list.d/google-chrome.list \
  && for i in 1 2 3; do apt-get update && break || sleep 5; done \
  && apt-get install -y --no-install-recommends google-chrome-stable \
  && rm -rf /var/lib/apt/lists/*

# Locale + timezone — match the egress region (US / America/Chicago) so the
# browser's clock and locale agree with its IP address. A UTC clock and a
# C.UTF-8 locale behind a US public IP is an easy detection contradiction.
RUN sed -i 's/^# *\(en_US.UTF-8 UTF-8\)/\1/' /etc/locale.gen \
  && locale-gen \
  && ln -snf /usr/share/zoneinfo/America/Chicago /etc/localtime \
  && echo "America/Chicago" > /etc/timezone
ENV LANG=en_US.UTF-8 \
    LC_ALL=en_US.UTF-8 \
    TZ=America/Chicago

# noVNC client — apt's Jammy package is 1.0.0, which has NO automatic clipboard
# sync (copy/paste across the VNC boundary silently fails — owner report
# 2026-12-09). Serve a pinned newer release (1.5.x adds clipboard up/down sync)
# from /opt/novnc instead of /usr/share/novnc.
ARG NOVNC_VERSION=1.5.0
RUN mkdir -p /opt/novnc \
  && curl -fsSL "https://github.com/novnc/noVNC/archive/refs/tags/v${NOVNC_VERSION}.tar.gz" \
       | tar xz -C /opt/novnc --strip-components=1 \
  && test -f /opt/novnc/vnc.html
# Chrome profile directory (mounted over by docker run -v)
ENV CHROME_PROFILE_DIR=/home/user/chrome-profile
# Branded Google Chrome (installed above) — not the Chrome for Testing build
ENV CHROME_BIN=/usr/bin/google-chrome-stable
# X display — Chrome must connect to Xvfb on :99
ENV DISPLAY=:99
RUN mkdir -p /home/user && chown -R root:root /home/user

# Stealth Chromium flags — hides automation fingerprints banks/site flaggers detect
# Do NOT pass --disable-gpu on Xvfb: it kills WebGL entirely ("Canvas has no webgl
# context" — a loud bot tell on bot.sannysoft.com). Instead render GL in software via
# ANGLE/SwiftShader (--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader),
# which keeps the GPU process up with a real WebGL context and no black screen.
# --webrtc-ip-handling-policy=disable_non_proxied_udp: WebRTC gathers ICE
# candidates over UDP, which an HTTP/SOCKS proxy does NOT tunnel — a page can
# read the host candidate (container IP 172.17.x) and the STUN srflx candidate
# (the real public egress IP) even when every HTTP request is proxied. This
# policy emits no candidates unless UDP rides the proxy, so neither leaks.
# Safe here: noVNC streams over WebSocket, not WebRTC, so nothing in the
# viewer depends on WebRTC UDP. (The enterprise spelling
# --force-webrtc-ip-handling-policy does NOT work as a command-line flag.)
ENV CHROME_FLAGS="--no-sandbox --disable-dev-shm-usage --disable-blink-features=AutomationControlled --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist --disable-features=IsolateOrigins,site-per-process --window-size=1920,1080 --lang=en-US --no-first-run --no-default-browser-check --webrtc-ip-handling-policy=disable_non_proxied_udp"

# noVNC listens on 6080 via websockify proxying x11vnc on 5900
EXPOSE 6080

WORKDIR /home/user

# Launch: Xvfb -> Fluxbox -> Chrome -> x11vnc -> websockify on 6080
# noVNC client served from /opt/novnc (pinned 1.5.x, clipboard sync)
CMD sh -c '\
  unset WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS && \
  rm -f /tmp/.X99-lock /tmp/.X11-unix/X99 && \
  mkdir -p $CHROME_PROFILE_DIR && \
  Xvfb :99 -screen 0 1920x1080x24 +extension RANDR & \
  sleep 1 && \
  DISPLAY=:99 fluxbox & \
  sleep 2 && \
  DISPLAY=:99 $CHROME_BIN $CHROME_FLAGS --user-data-dir=$CHROME_PROFILE_DIR ${CHROME_REMOTE_DEBUG:+--remote-debugging-port=9222} & \
  sleep 3 && \
  x11vnc -display :99 -nopw -forever -shared -bg & \
  sleep 1 && \
  websockify --web /opt/novnc 6080 localhost:5900 & \
  wait'