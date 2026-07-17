{pkgs}: {
  deps = [
    pkgs.gradle
    pkgs.x11vnc
    pkgs.curl
    pkgs.unzip
    pkgs.openjdk17
    pkgs.inetutils
    pkgs.xvfb-run
    pkgs.chromium
  ];
}
