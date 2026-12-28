# DevFerry loopback TLS fixture

`loopback.pfx` contains a publicly committed test key and its self-signed certificate. The certificate identifies `127.0.0.1` and expires on January 1, 2044. Use these files exclusively in loopback tests.

The tests temporarily add `loopback-cert.pem` to the Node worker's trust store for verified HTTPS cases and restore the original trust store afterward. An untrusted certificate case runs before the fixture certificate is trusted. The fixture is outside the shipped application resources.
