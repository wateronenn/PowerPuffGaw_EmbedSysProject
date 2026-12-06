"""Create local CA/server certs and configure ONLY the ignored Gateway settings.
Usage: python tools/setup-local-tls.py [192.168.137.1]
Private keys stay in .local-tls (gitignored). Does not start AI/backend services.
"""
import ipaddress, pathlib, re, shutil, subprocess, sys, os
root=pathlib.Path(__file__).resolve().parents[1]
host=str(ipaddress.ip_address(sys.argv[1] if len(sys.argv)>1 else "192.168.137.1"))
folder=root/".local-tls";folder.mkdir(exist_ok=True)
openssl=shutil.which("openssl")
if not openssl:raise SystemExit("Install OpenSSL or run from a terminal where openssl is available.")
(folder/"openssl.cnf").write_text("[req]\ndistinguished_name=dn\n[dn]\n",encoding="ascii")
def run(*args):
    result=subprocess.run([openssl,*map(str,args)],capture_output=True,text=True,env={**os.environ,"OPENSSL_CONF":str(folder/"openssl.cnf")})
    if result.returncode:raise SystemExit("OpenSSL failed: "+result.stderr)
if not (folder/"root-ca.crt").exists():
    run("genpkey","-algorithm","RSA","-pkeyopt","rsa_keygen_bits:2048","-out",folder/"root-ca.key")
    run("req","-x509","-new","-sha256","-days","365","-key",folder/"root-ca.key","-subj","/CN=PowerPuffGaw Local Root CA","-addext","basicConstraints=critical,CA:TRUE","-addext","keyUsage=critical,keyCertSign,cRLSign","-out",folder/"root-ca.crt")
run("genpkey","-algorithm","RSA","-pkeyopt","rsa_keygen_bits:2048","-out",folder/"server.key")
run("req","-new","-key",folder/"server.key","-subj","/CN=PowerPuffGaw Gateway API","-out",folder/"server.csr")
(folder/"server.ext").write_text("basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:"+host+",DNS:"+host+",IP:127.0.0.1,DNS:localhost\n",encoding="ascii")
run("x509","-req","-in",folder/"server.csr","-CA",folder/"root-ca.crt","-CAkey",folder/"root-ca.key","-CAcreateserial","-days","90","-sha256","-extfile",folder/"server.ext","-out",folder/"server.crt")
settings=root/"hardware/LightGateway/TrackerSecrets.h"
if settings.exists():
    source=settings.read_text(encoding="utf-8")
    source,count=re.subn(r'constexpr char kTrackerApi\[\]\s*=\s*"[^"\n]*";',f'constexpr char kTrackerApi[] = "https://{host}:8443";',source)
    if count!=1:raise SystemExit("Could not identify kTrackerApi; private settings were not changed.")
    ca=(folder/"root-ca.crt").read_text(encoding="ascii").strip()
    source,count=re.subn(r'constexpr char kTrackerRootCa\[\]\s*=\s*(?:"[^";]*"|R"PEM\([\s\S]*?\)PEM");',lambda _: 'constexpr char kTrackerRootCa[] = R"PEM('+ca+'\n)PEM";',source)
    if count!=1:raise SystemExit("Could not identify kTrackerRootCa; private settings were not changed.")
    settings.write_text(source,encoding="utf-8")
    print("Gateway configured for verified HTTPS at https://"+host+":8443 (upload firmware to apply).")
print("Certificates ready. Keep .local-tls private. Server certificate expires after 90 days.")
