import sys
import wave


def load_wav(path):
    import numpy as np
    with wave.open(path, "rb") as wf:
        frames = wf.readframes(wf.getnframes())
        rate = wf.getframerate()
    audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    return audio, rate


def main():
    if len(sys.argv) < 2:
        print("")
        return
    wav = sys.argv[1]
    model_name = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] else "base"
    language = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None
    try:
        from faster_whisper import WhisperModel
        audio, rate = load_wav(wav)
        if rate != 16000:
            sys.stderr.write(f"frecuencia inesperada: {rate}")
            sys.exit(1)
        model = WhisperModel(model_name, device="cpu", compute_type="int8")
        segments, _info = model.transcribe(audio, language=language, vad_filter=True, beam_size=1)
        text = " ".join(seg.text.strip() for seg in segments if seg.text).strip()
        print(text, flush=True)
    except Exception as exc:
        import traceback
        traceback.print_exc(file=sys.stderr)
        sys.stderr.write(str(exc))
        sys.exit(1)


if __name__ == "__main__":
    main()
