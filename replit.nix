{pkgs}: {
  deps = [
    pkgs.curl
    pkgs.unzip
    pkgs.openjdk17
    pkgs.inetutils
    pkgs.xvfb-run
    pkgs.chromium
  ];
}
