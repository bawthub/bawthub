# Build environment for the BawtHub Android shell: JDK 21, Node 24 and the
# Android SDK pieces Capacitor 9 needs. Used by mobile/build/build-apk.sh.
FROM eclipse-temurin:21-jdk

ARG CMDLINE_TOOLS=17093898
ARG NODE_VERSION=24.21.0
ENV ANDROID_HOME=/opt/android-sdk \
    ANDROID_SDK_ROOT=/opt/android-sdk \
    GRADLE_USER_HOME=/cache/gradle \
    npm_config_cache=/cache/npm
ENV PATH=/opt/node/bin:${ANDROID_HOME}/cmdline-tools/latest/bin:${ANDROID_HOME}/platform-tools:${PATH}

RUN apt-get update && apt-get install -y --no-install-recommends unzip curl xz-utils ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /opt/node && curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
    | tar -xJ -C /opt/node --strip-components=1 \
 && mkdir -p ${ANDROID_HOME}/cmdline-tools \
 && curl -fsSL -o /tmp/clt.zip "https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS}_latest.zip" \
 && unzip -q /tmp/clt.zip -d ${ANDROID_HOME}/cmdline-tools && mv ${ANDROID_HOME}/cmdline-tools/cmdline-tools ${ANDROID_HOME}/cmdline-tools/latest \
 && rm /tmp/clt.zip \
 && yes | sdkmanager --licenses >/dev/null \
 && sdkmanager "platform-tools" "platforms;android-37.0" "build-tools;37.0.0" "build-tools;36.0.0" >/dev/null \
 && chmod -R a+rwX ${ANDROID_HOME}

# A new cache volume copies this folder's mode, and the build runs as the
# host user, not root.
RUN mkdir -p /cache && chmod 1777 /cache

WORKDIR /src
