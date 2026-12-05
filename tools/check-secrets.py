"""Read-only audit. Prints credential NAMES/paths, never credential values.
History is audited too; finding an old credential requires revocation, not just .gitignore.
"""
import pathlib,re,subprocess,sys
root=pathlib.Path(__file__).resolve().parents[1]
secrets={}
for path in [root/"system/backend/.env",root/"system/dashboard/.env.local"]:
    if not path.exists():continue
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        match=re.match(r"([A-Z_]*(?:KEY|TOKEN|PASSWORD)[A-Z_]*)\s*=\s*(.+)",line)
        if match:
            value=match[2].strip().strip('"').strip("'")
            if len(value)>=6:secrets[match[1]]=value.encode()
path=root/"hardware/LightGateway/TrackerSecrets.h"
if path.exists():
    for name,value in re.findall(r'constexpr char (kDeviceKey|kWifiPassword)\[\]\s*=\s*"([^"\n]+)"',path.read_text(encoding="utf-8")):
        if len(value)>=6:secrets[name]=value.encode()
findings=set();revision="";path=""
process=subprocess.Popen(["git","log","--all","--format=REV:%h","--no-ext-diff","-p","--",".",":!*.pdf",":!*.png",":!*.jpg",":!*.svg"],cwd=root,stdout=subprocess.PIPE)
for line in process.stdout:
    if line.startswith(b"REV:"):revision=line.decode(errors="replace").strip()[4:]
    if line.startswith(b"+++ b/"):path=line.decode(errors="replace").strip()[6:]
    if not line.startswith(b"+") or line.startswith(b"+++"):continue
    for name,value in secrets.items():
        if value in line:findings.add((revision,path,name))
    if re.search(rb"AIza[0-9A-Za-z_-]{35}|sb_secret_[0-9A-Za-z_-]{16,}",line):findings.add((revision,path,"API_KEY_PATTERN"))
process.wait()
for revision,path,name in sorted(findings):print(f"CREDENTIAL_HISTORY_MATCH {name} {revision} {path}")
print("History audit:","MATCHES FOUND; review/revoke affected credentials" if findings else "no current credential values or recognized API key patterns found in text history")
for private in ["hardware/LightGateway/TrackerSecrets.h","system/backend/.env",".local-tls/server.key",".local-tls/root-ca.key"]:
    tracked=subprocess.run(["git","ls-files","--error-unmatch",private],cwd=root,capture_output=True).returncode==0
    ignored=subprocess.run(["git","check-ignore","-q",private],cwd=root).returncode==0
    print(private, "TRACKED (FAIL)" if tracked else "ignored" if ignored else "not tracked but NOT IGNORED")
sys.exit(bool(findings))
