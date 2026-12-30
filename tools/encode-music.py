"""Optional local conversion of the supplied WAV streams to web MP3s.

No encoder is required by GitHub Pages. The generated music/ files travel
with the web source. Set LAME_LIBRARY if the encoder is elsewhere.
"""
import array
import base64
import ctypes as C
import ctypes.util
from hashlib import sha256
import json
import os
from pathlib import Path
import struct

ROOT = Path(__file__).resolve().parents[1]
GAME = ROOT / 'web/game'
OUT = GAME / 'music'


def encoder():
    candidates = [
        os.environ.get('LAME_LIBRARY'),
        ctypes.util.find_library('mp3lame'),
        '/Applications/Audacity.app/Contents/Frameworks/libmp3lame.dylib',
    ]
    for path in candidates:
        if path:
            try:
                return C.CDLL(path)
            except OSError:
                pass
    raise RuntimeError('Set LAME_LIBRARY to an installed libmp3lame shared library.')


def function(lib, name, args, result=C.c_int):
    fn = getattr(lib, name)
    fn.argtypes = args
    fn.restype = result
    return fn


def encode(lib, samples, rate):
    state = function(lib, 'lame_init', [], C.c_void_p)()
    if not state:
        raise RuntimeError('LAME initialization failed')
    try:
        settings = {
            'num_channels': 1, 'in_samplerate': rate, 'out_samplerate': rate,
            'VBR': 3, 'VBR_mean_bitrate_kbps': 48, 'quality': 2, 'bWriteVbrTag': 1,
        }
        for name,value in settings.items():
            if function(lib,'lame_set_'+name,[C.c_void_p,C.c_int])(state,value) < 0:
                raise RuntimeError('LAME rejected '+name)
        if function(lib,'lame_init_params',[C.c_void_p])(state) < 0:
            raise RuntimeError('LAME parameter initialization failed')
        pcm=array.array('h',((value-128)<<8 for value in samples))
        pcm_ptr=(C.c_short*len(pcm)).from_buffer(pcm)
        output=C.create_string_buffer(int(1.25*len(pcm))+7200)
        n=function(lib,'lame_encode_buffer',[C.c_void_p,C.c_void_p,C.c_void_p,C.c_int,C.c_void_p,C.c_int])(
            state,pcm_ptr,pcm_ptr,len(pcm),output,len(output))
        if n < 0:
            raise RuntimeError('LAME encode failed')
        tail=C.create_string_buffer(7200)
        end=function(lib,'lame_encode_flush',[C.c_void_p,C.c_void_p,C.c_int])(state,tail,len(tail))
        if end < 0:
            raise RuntimeError('LAME flush failed')
        encoded=bytearray(output.raw[:n]+tail.raw[:end])
        # Write LAME's gapless delay/padding metadata into the reserved
        # first frame, including for constant bitrate encodes.
        tag=C.create_string_buffer(7200)
        count=function(lib,'lame_get_lametag_frame',[C.c_void_p,C.c_void_p,C.c_size_t],C.c_size_t)(state,tag,len(tag))
        if not count or count>len(tag) or count>len(encoded):
            raise RuntimeError(f'LAME did not emit its gapless tag: {count}; enabled={function(lib,"lame_get_bWriteVbrTag",[C.c_void_p])(state)}')
        encoded[:count]=tag.raw[:count]
        return bytes(encoded)
    finally:
        function(lib,'lame_close',[C.c_void_p])(state)


def main():
    lib=encoder()
    OUT.mkdir(exist_ok=True)
    metadata={}
    for source in sorted(GAME.glob('*.WAV')):
        original=source.read_bytes()
        if original[:4]!=b'RIFF' or original[8:16]!=b'WAVEfmt ' or original[36:40]!=b'data':
            raise ValueError('Unexpected WAV layout: '+source.name)
        fmt,channels,rate,_,align,bits=struct.unpack_from('<HHIIHH',original,20)
        if (fmt,channels,align,bits)!=(1,1,1,8):
            raise ValueError('Expected mono unsigned PCM8: '+source.name)
        frames=struct.unpack_from('<I',original,40)[0]
        audio=original[44:44+frames]
        assert len(audio)==frames
        file=source.stem+'.mp3'
        encoded=encode(lib,audio,rate)
        (OUT/file).write_bytes(encoded)
        metadata[source.name]=dict(file='music/'+file,frames=frames,rate=rate,
            header=base64.b64encode(original[:44]).decode(),
            tail=base64.b64encode(original[44+frames:]).decode(),
            sourceSha256=sha256(original).hexdigest())
        print(f'{source.name}: {len(original):,} → {len(encoded):,} bytes')
    (OUT/'index.json').write_text(json.dumps(metadata,indent=2)+'\n')


if __name__=='__main__':
    main()
