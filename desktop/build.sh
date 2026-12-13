set -e
cd /home/claude/desktop
python3 - <<'PY'
s=open('/home/claude/master-app/index.html').read(); d=open('/home/claude/master-app/dsp.js').read(); w=open('/home/claude/master-app/worker.js').read()
inj='<script type="text/plain" id="src-dsp">\n'+d+'\n</script>\n<script type="text/plain" id="src-worker">\n'+w+'\n</script>\n'
open('/home/claude/offline/NullPuls Master.html','w').write(s.replace('<button id="helpBtn"', inj+'<button id="helpBtn"',1).replace('<title>NullPuls Master</title>','<title>NullPuls Master (Offline)</title>',1))
lame=open('node_modules/lamejs/lame.min.js').read()
a="if (!lameLoaded) { importScripts('https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js'); lameLoaded = true; }"
assert a in w; w2=lame+"\n;\n"+w.replace(a,"lameLoaded = true;")
inj2='<script type="text/plain" id="src-dsp">\n'+d+'\n</script>\n<script type="text/plain" id="src-worker">\n'+w2+'\n</script>\n'
o=s.replace('<button id="helpBtn"', inj2+'<button id="helpBtn"',1)
b="'Offline-Version · Regal in diesem Browser gespeichert'"; assert b in o
o=o.replace(b,"(/Electron/.test(navigator.userAgent) ? 'Desktop-App · Regal auf diesem PC gespeichert' : 'Offline-Version · Regal in diesem Browser gespeichert')",1)
open('app/index.html','w').write(o)
PY
npx @electron/packager ./app "NullPuls Master" --platform=win32 --arch=x64 --out=dist --overwrite --electron-version=$(node -p "require('./node_modules/electron/package.json').version") --app-copyright="NullPuls" >/dev/null
node seticon.js "dist/NullPuls Master-win32-x64/NullPuls Master.exe" build/icon.ico
find "dist/NullPuls Master-win32-x64/locales" -type f ! -name 'de.pak' ! -name 'en-US.pak' -delete
makensis -V2 installer.nsi
ls -la dist/*.exe
# Webseite + Quellcode ins GitHub-Projekt
R=/home/claude/master
cp "/home/claude/offline/NullPuls Master.html" $R/index.html && sed -i 's#<title>NullPuls Master (Offline)</title>#<title>NullPuls Master</title>#' $R/index.html
cp app/index.html $R/desktop.html
mkdir -p $R/src $R/desktop
cp /home/claude/master-app/index.html /home/claude/master-app/dsp.js /home/claude/master-app/worker.js $R/src/
cp app/main.js app/package.json installer.nsi build.sh seticon.js $R/desktop/
cp app/icon.png $R/desktop/ 2>/dev/null || true
