import sys, zlib, struct

# Lit /tmp/shot.png (capture émulateur) et affiche, en pour mille, la part
# de pixels "clairs" (luminance > 48). Une UI rendue (logo, textes, barre)
# dépasse largement quelques pour mille ; un écran uniforme sombre
# (WebView pleine écran jamais rendue, splash bloqué) reste à ~0.
# En cas de format non reconnu, affiche "?<raison>" pour diagnostic.

PATH = '/tmp/shot.png'

def fail(reason):
    print('?' + reason)
    sys.exit(0)

try:
    data = open(PATH, 'rb').read()
except Exception:
    fail('absent')

if len(data) < 8 or data[:8] != b'\x89PNG\r\n\x1a\n':
    fail('badmagic-taille=%d' % len(data))

pos = 8
idat = b''
plte = []
w = h = depth = ctype = interlace = None
while pos + 8 <= len(data):
    ln = struct.unpack('>I', data[pos:pos + 4])[0]
    typ = data[pos + 4:pos + 8]
    chunk = data[pos + 8:pos + 8 + ln]
    if typ == b'IHDR' and len(chunk) >= 13:
        w, h, depth, ctype, _c, _f, interlace = struct.unpack('>IIBBBBB', chunk[:13])
    elif typ == b'PLTE':
        plte = [tuple(chunk[i:i + 3]) for i in range(0, len(chunk) - 2, 3)]
    elif typ == b'IDAT':
        idat += chunk
    elif typ == b'IEND':
        break
    pos += 12 + ln

if w is None or depth != 8 or interlace != 0:
    fail('ihdr w=%s h=%s depth=%s ctype=%s interlace=%s' % (w, h, depth, ctype, interlace))

channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(ctype)
if channels is None:
    fail('ctype=%s' % ctype)
if ctype == 3 and not plte:
    fail('palette-absente')

try:
    raw = zlib.decompress(idat)
except Exception as e:
    fail('zlib %s' % e)

bpp = channels
stride = w * bpp
if len(raw) < h * (stride + 1):
    fail('tronque raw=%d attendu=%d' % (len(raw), h * (stride + 1)))

out = bytearray(h * stride)
prev = bytearray(stride)
p = 0
for y in range(h):
    f = raw[p]; p += 1
    line = bytearray(raw[p:p + stride]); p += stride
    if f == 1:
        for i in range(bpp, stride):
            line[i] = (line[i] + line[i - bpp]) & 0xFF
    elif f == 2:
        for i in range(stride):
            line[i] = (line[i] + prev[i]) & 0xFF
    elif f == 3:
        for i in range(stride):
            a = line[i - bpp] if i >= bpp else 0
            line[i] = (line[i] + ((a + prev[i]) >> 1)) & 0xFF
    elif f == 4:
        for i in range(stride):
            a = line[i - bpp] if i >= bpp else 0
            b = prev[i]
            c = prev[i - bpp] if i >= bpp else 0
            pp = a + b - c
            pa, pb, pc = abs(pp - a), abs(pp - b), abs(pp - c)
            pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
            line[i] = (line[i] + pr) & 0xFF
    out[y * stride:(y + 1) * stride] = line
    prev = line

total = w * h
clear = 0
if ctype == 2 or ctype == 6:
    for i in range(0, len(out), bpp):
        lum = (out[i] * 299 + out[i + 1] * 587 + out[i + 2] * 114) // 1000
        if lum > 48:
            clear += 1
elif ctype == 0 or ctype == 4:
    for i in range(0, len(out), bpp):
        if out[i] > 48:
            clear += 1
else:  # palette
    for idx in out:
        if idx < len(plte):
            r, g, b = plte[idx]
            if (r * 299 + g * 587 + b * 114) // 1000 > 48:
                clear += 1

print(clear * 1000 // max(total, 1))
