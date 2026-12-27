// AudioTap.exe — system-audio (loopback) + mic tap for Open Ai caller.
//
// Emits 16 kHz mono s16le 20 ms frames (640 bytes) over a named pipe.
// Wire protocol (all little-endian):
//
//   Frame (server->client), 24-byte header:
//     'AUDP' u32 | source u32 (0=them,1=me) | seq u32 | pcmLen u32 |
//     rms f32 | speech u32 | pcm[pcmLen]
//   Event (server->client): 'AUDE' | jsonLen u32 | utf8-json
//   Cmd   (client->server): 'ATCM' | jsonLen u32 | utf8-json  {"cmd":"start|stop|devices|exit"}
//
// `speech` is a cheap energy-VAD hint (informational only); the authoritative
// Silero VAD runs in the Electron main process via onnxruntime-node.

using System.Buffers.Binary;
using System.IO.Pipes;
using System.Text.Json;
using System.Text.Json.Serialization;
using NAudio.CoreAudioApi;
using NAudio.Wave;

// NamedPipeServerStream prepends \\.\pipe\ itself — pass a BARE name or the
// pipe ends up as \\.\pipe\pipe\<name> and clients never find it. Accept the
// fully-qualified form on the command line for convenience and strip it here.
var rawPipe = GetArg(args, "--pipe") ?? @"openaicaller-audio";
const string PipePrefix = @"\\.\pipe\";
var pipeName = rawPipe.StartsWith(PipePrefix, StringComparison.OrdinalIgnoreCase)
    ? rawPipe[PipePrefix.Length..]
    : rawPipe;

// Interviewer-only: --no-mic skips the candidate microphone tap entirely — the
// mic is never opened. The copilot answers from the interviewer (loopback) only.
var noMic = args.Contains("--no-mic");

if (args.Contains("--devices"))
{
    DeviceScanner.Dump();
    return 0;
}

var engine = new AudioEngine(noMic);
Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    engine.Dispose();
};

await ServeAsync(pipeName, engine);
return 0;

static string? GetArg(string[] args, string name)
{
    for (int i = 0; i < args.Length - 1; i++)
        if (args[i] == name) return args[i + 1];
    return null;
}

// Framing magic constants live in the Proto class below (top-level consts are
// not visible to class methods).

// ---------------------------------------------------------------------------
// Pipe server
// ---------------------------------------------------------------------------

static async Task ServeAsync(string pipeName, AudioEngine engine)
{
    while (true)
    {
        using var server = new NamedPipeServerStream(
            pipeName,
            PipeDirection.InOut,
            1,
            PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous);

        try
        {
            await server.WaitForConnectionAsync();
        }
        catch (OperationCanceledException)
        {
            break;
        }

        Console.Error.WriteLine("[audiotap] client connected");
        var writer = new PipeWriter(server);
        engine.Attach(writer);
        writer.SendEvent(new { type = "ready" });
        writer.SendEvent(DeviceScanner.Describe());

        try
        {
            await HandleCommandsAsync(server, engine, writer);
        }
        finally
        {
            engine.Detach(writer);
            Console.Error.WriteLine("[audiotap] client disconnected");
        }
    }
}

static async Task HandleCommandsAsync(NamedPipeServerStream pipe, AudioEngine engine, PipeWriter writer)
{
    var magic = new byte[4];
    while (true)
    {
        await pipe.ReadExactlyAsync(magic);
        uint tag = BinaryPrimitives.ReadUInt32LittleEndian(magic);
        if (tag != Proto.CmdMagic) break; // unexpected stream state; main process reconnects

        var lenBuf = new byte[4];
        await pipe.ReadExactlyAsync(lenBuf);
        int len = BinaryPrimitives.ReadInt32LittleEndian(lenBuf);
        if (len <= 0 || len > 64 * 1024) break;

        var json = new byte[len];
        await pipe.ReadExactlyAsync(json);

        Command cmd;
        try
        {
            cmd = JsonSerializer.Deserialize<Command>(json) ?? new Command();
        }
        catch
        {
            continue;
        }

        switch (cmd.cmd?.ToLowerInvariant())
        {
            case "start":
                engine.Start();
                writer.SendEvent(new { type = "started" });
                break;
            case "stop":
                engine.Stop();
                writer.SendEvent(new { type = "stopped" });
                break;
            case "devices":
                writer.SendEvent(DeviceScanner.Describe());
                break;
            case "exit":
                engine.Dispose();
                Environment.Exit(0);
                break;
            default:
                writer.SendEvent(new { type = "error", message = $"unknown cmd '{cmd.cmd}'" });
                break;
        }
    }
}

static class Proto
{
    public const uint FrameMagic = 0x50445541; // 'AUDP'
    public const uint EventMagic = 0x45445541; // 'AUDE'
    public const uint CmdMagic = 0x4d435441;   // 'ATCM'
}

sealed class Command
{
    [JsonPropertyName("cmd")] public string? cmd { get; set; }
}

/// Thread-safe framed writer over the pipe.
sealed class PipeWriter
{
    private readonly Stream _pipe;
    private readonly object _lock = new();

    public PipeWriter(Stream pipe) => _pipe = pipe;

    public void SendFrame(uint source, uint seq, byte[] pcm, float rms, bool speech)
    {
        var header = new byte[24];
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(0, 4), Proto.FrameMagic);
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(4, 4), source);
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(8, 4), seq);
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(12, 4), (uint)pcm.Length);
        BinaryPrimitives.WriteSingleLittleEndian(header.AsSpan(16, 4), rms);
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(20, 4), speech ? 1u : 0u);
        lock (_lock)
        {
            _pipe.Write(header);
            _pipe.Write(pcm);
        }
    }

    public void SendEvent(object payload)
    {
        var json = JsonSerializer.SerializeToUtf8Bytes(payload, new JsonSerializerOptions
        {
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        });
        var header = new byte[8];
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(0, 4), Proto.EventMagic);
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(4, 4), (uint)json.Length);
        lock (_lock)
        {
            _pipe.Write(header);
            _pipe.Write(json);
        }
    }
}

// ---------------------------------------------------------------------------
// Audio engine
// ---------------------------------------------------------------------------

sealed class AudioEngine : IDisposable
{
    public const int SampleRate = 16000;
    public const int FrameSamples = 320; // 20 ms
    public const int FrameBytes = FrameSamples * 2; // s16le mono

    private PipeWriter? _writer;
    private Thread? _loopThread;
    private Thread? _micThread;
    private volatile bool _running;
    private uint _seqThem;
    private uint _seqMe;

    private readonly bool _noMic;
    public AudioEngine(bool noMic = false) => _noMic = noMic;

    public void Attach(PipeWriter writer) => _writer = writer;

    public void Detach(PipeWriter writer)
    {
        if (ReferenceEquals(_writer, writer)) _writer = null;
    }

    public void Start()
    {
        if (_running) return;
        _running = true;
        _loopThread = new Thread(LoopbackLoop) { IsBackground = true, Name = "loopback" };
        _loopThread.Start();
        if (!_noMic)
        {
            _micThread = new Thread(MicLoop) { IsBackground = true, Name = "mic" };
            _micThread.Start();
        }
    }

    public void Stop() => _running = false;

    public void Dispose()
    {
        Stop();
        _loopThread?.Join(1000);
        _micThread?.Join(1000);
    }

    // --- interviewer: WASAPI loopback on the default render device ---------

    private void LoopbackLoop()
    {
        WasapiLoopbackCapture? capture = null;
        try
        {
            capture = new WasapiLoopbackCapture();

            // Loopback delivers raw device-mix buffers (typically 48 kHz stereo
            // float or 24-bit PCM), and WasapiLoopbackCapture is IWaveIn-only —
            // there is no IWaveProvider to cast or resample from. Convert to the
            // 16 kHz mono s16le the wire protocol promises inside the tap.
            var converter = new FormatConverter(capture.WaveFormat, SampleRate);

            var buf = new RingBuffer();
            var convertErrorReported = false;
            capture.DataAvailable += (_, e) =>
            {
                byte[] pcm;
                try
                {
                    pcm = converter.Process(e.Buffer, e.BytesRecorded);
                }
                catch (Exception ex)
                {
                    if (!convertErrorReported)
                    {
                        convertErrorReported = true;
                        SafeEvent(new { type = "error", source = "them", message = $"convert: {ex.Message}" });
                    }
                    return;
                }
                if (pcm.Length > 0) buf.Write(pcm, 0, pcm.Length);
            };

            // Loopback delivers nothing while nothing renders, but STT streams
            // need a continuous clock. Emit silence when idle > 100 ms.
            var silence = new byte[FrameBytes];
            long lastData = Environment.TickCount64;

            capture.StartRecording();
            while (_running)
            {
                Thread.Sleep(10);
                if (buf.Count >= FrameBytes)
                {
                    var frame = buf.Read(FrameBytes);
                    lastData = Environment.TickCount64;
                    Emit(0, ref _seqThem, frame);
                }
                else if (Environment.TickCount64 - lastData > 100)
                {
                    Emit(0, ref _seqThem, silence);
                }
            }
            capture.StopRecording();
        }
        catch (Exception ex)
        {
            SafeEvent(new { type = "error", source = "them", message = ex.Message });
        }
        finally
        {
            capture?.Dispose();
        }
    }

    // --- candidate: default capture device (mic) ---------------------------

    private void MicLoop()
    {
        WaveInEvent? mic = null;
        try
        {
            mic = new WaveInEvent
            {
                WaveFormat = new WaveFormat(SampleRate, 16, 1),
                BufferMilliseconds = 100,
            };

            var buf = new RingBuffer();
            mic.DataAvailable += (_, e) => buf.Write(e.Buffer, 0, e.BytesRecorded);
            mic.RecordingStopped += (_, e) =>
            {
                if (e.Exception != null)
                    SafeEvent(new { type = "error", source = "me", message = e.Exception.Message });
            };

            mic.StartRecording();
            while (_running)
            {
                Thread.Sleep(10);
                if (buf.Count >= FrameBytes)
                {
                    var frame = buf.Read(FrameBytes);
                    Emit(1, ref _seqMe, frame);
                }
            }
            mic.StopRecording();
        }
        catch (Exception ex)
        {
            // Device unplugged or unavailable: report, keep loopback alive.
            SafeEvent(new { type = "error", source = "me", message = ex.Message });
        }
        finally
        {
            mic?.Dispose();
        }
    }

    private void Emit(uint source, ref uint seq, byte[] frame)
    {
        var writer = _writer;
        if (writer == null) return;
        float rms = Rms16(frame);
        writer.SendFrame(source, Interlocked.Increment(ref seq), frame, rms, rms > 0.01f);
    }

    private void SafeEvent(object payload)
    {
        try { _writer?.SendEvent(payload); } catch { /* client gone */ }
    }

    public static float Rms16(byte[] pcm)
    {
        if (pcm.Length < 2) return 0f;
        double sum = 0;
        for (int i = 0; i + 1 < pcm.Length; i += 2)
        {
            double s = BinaryPrimitives.ReadInt16LittleEndian(pcm.AsSpan(i, 2));
            sum += s * s;
        }
        double rms = Math.Sqrt(sum / (pcm.Length / 2.0));
        return (float)(rms / 32768.0);
    }
}

/// Stateful converter: arbitrary WASAPI mix-format buffers -> dst-rate mono s16le.
///
/// Handles PCM 16/24/32 and IEEE float 32/64 (packed and extensible subformats),
/// downmixes to mono, and resamples with weighted box-average decimation
/// (linear interpolation when upsampling). Kept stateful across DataAvailable
/// callbacks so resample windows can straddle buffer boundaries. Deliberately
/// avoids MediaFoundationResampler: its COM interop is trim-hostile and it
/// needs an IWaveProvider source, which loopback capture does not implement.
sealed class FormatConverter
{
    private enum SampleKind { Pcm16, Pcm24, Pcm32, Float32, Float64 }

    private static readonly Guid PcmSubFormat = new("00000001-0000-0010-8000-00AA00389B71");
    private static readonly Guid FloatSubFormat = new("00000003-0000-0010-8000-00AA00389B71");

    private readonly int _bytesPerSample;
    private readonly int _channels;
    private readonly SampleKind _kind;
    private readonly double _ratio; // srcRate / dstRate

    private double[] _in = new double[1 << 14]; // pending mono samples [0.._inCount)
    private int _inCount;
    private long _inBase;  // absolute input-sample index of _in[0]
    private long _outNext; // next output sample to emit
    private byte[] _byteRemainder = Array.Empty<byte>();
    private readonly List<byte> _out = new();

    public FormatConverter(WaveFormat src, int dstRate)
    {
        if (src.SampleRate <= 0 || src.Channels <= 0 || dstRate <= 0)
            throw new ArgumentException("invalid wave format for conversion");
        _channels = src.Channels;
        _bytesPerSample = Math.Max(1, src.BlockAlign / _channels);
        _ratio = (double)src.SampleRate / dstRate;
        _kind = ResolveKind(src);
    }

    private static SampleKind ResolveKind(WaveFormat wf)
    {
        // Extensible carries the real subformat GUID; plain formats expose it
        // via Encoding (Pcm=1, IeeeFloat=3, Extensible=65534 with a GUID inside).
        Guid sub = wf is WaveFormatExtensible ext ? ext.SubFormat : Guid.Empty;
        bool isFloat = sub == FloatSubFormat ||
                       (sub == Guid.Empty && wf.Encoding == WaveFormatEncoding.IeeeFloat);
        int bps = Math.Max(1, wf.BlockAlign / Math.Max(1, wf.Channels));
        if (isFloat) return bps >= 8 ? SampleKind.Float64 : SampleKind.Float32;
        return bps switch
        {
            <= 2 => SampleKind.Pcm16,
            3 => SampleKind.Pcm24,
            _ => SampleKind.Pcm32,
        };
    }

    /// Feed one raw capture buffer; returns converted s16le mono bytes
    /// (empty while the next resample window is not yet complete).
    public byte[] Process(byte[] data, int count)
    {
        byte[] joined;
        if (_byteRemainder.Length == 0)
        {
            joined = data;
        }
        else
        {
            joined = new byte[_byteRemainder.Length + count];
            Buffer.BlockCopy(_byteRemainder, 0, joined, 0, _byteRemainder.Length);
            Buffer.BlockCopy(data, 0, joined, _byteRemainder.Length, count);
            _byteRemainder = Array.Empty<byte>();
        }

        int frameBytes = _bytesPerSample * _channels;
        int usable = joined.Length - (joined.Length % frameBytes);
        if (usable < joined.Length)
            _byteRemainder = joined[usable..].ToArray();

        int frameCount = usable / frameBytes;
        EnsureInputCapacity(frameCount);
        for (int f = 0; f < frameCount; f++)
        {
            double sum = 0;
            int off = f * frameBytes;
            for (int c = 0; c < _channels; c++)
                sum += ReadSample(joined, off + c * _bytesPerSample);
            _in[_inCount++] = sum / _channels;
        }

        _out.Clear();
        while (true)
        {
            double start = _outNext * _ratio;
            double end = (_outNext + 1) * _ratio;
            if (end > _inBase + _inCount) break; // window not fully buffered yet
            double v = _ratio >= 1.0 ? BoxAverage(start, end) : Interpolate((start + end) / 2.0);
            AppendS16(v);
            _outNext++;
        }

        // Drop input fully covered by emitted windows.
        int consumed = (int)(_outNext * _ratio) - (int)_inBase;
        if (consumed > 0)
        {
            consumed = Math.Min(consumed, _inCount);
            Array.Copy(_in, consumed, _in, 0, _inCount - consumed);
            _inCount -= consumed;
            _inBase += consumed;
        }

        return _out.ToArray();
    }

    private double BoxAverage(double start, double end)
    {
        // Weighted average over [start, end); edge samples count only for the
        // fraction of the window they cover.
        double sum = 0, weight = 0;
        int lo = (int)Math.Floor(start);
        int hi = (int)Math.Ceiling(end);
        for (int i = lo; i < hi; i++)
        {
            double overlap = Math.Min(end, i + 1) - Math.Max(start, i);
            if (overlap <= 0) continue;
            sum += _in[i - (int)_inBase] * overlap;
            weight += overlap;
        }
        return weight > 0 ? sum / weight : 0;
    }

    private double Interpolate(double pos)
    {
        int i = (int)Math.Floor(pos);
        double frac = pos - i;
        double a = _in[Math.Clamp(i - (int)_inBase, 0, _inCount - 1)];
        double b = _in[Math.Clamp(i + 1 - (int)_inBase, 0, _inCount - 1)];
        return a + (b - a) * frac;
    }

    private void EnsureInputCapacity(int need)
    {
        if (_inCount + need <= _in.Length) return;
        var bigger = new double[Math.Max(_in.Length * 2, _inCount + need)];
        Array.Copy(_in, 0, bigger, 0, _inCount);
        _in = bigger;
    }

    private double ReadSample(byte[] buf, int off) => _kind switch
    {
        SampleKind.Pcm16 => BinaryPrimitives.ReadInt16LittleEndian(buf.AsSpan(off, 2)) / 32768.0,
        SampleKind.Pcm24 => ReadPcm24(buf, off) / 8388608.0,
        SampleKind.Pcm32 => BinaryPrimitives.ReadInt32LittleEndian(buf.AsSpan(off, 4)) / 2147483648.0,
        SampleKind.Float32 => BinaryPrimitives.ReadSingleLittleEndian(buf.AsSpan(off, 4)),
        _ => BinaryPrimitives.ReadDoubleLittleEndian(buf.AsSpan(off, 8)),
    };

    private static double ReadPcm24(byte[] buf, int off)
    {
        int v = buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16);
        if ((v & 0x800000) != 0) v |= unchecked((int)0xFF000000); // sign-extend
        return v;
    }

    private void AppendS16(double v)
    {
        double clamped = Math.Clamp(v, -1.0, 1.0);
        int s = (int)Math.Round(clamped * 32767.0);
        if (s < -32768) s = -32768;
        else if (s > 32767) s = 32767;
        _out.Add((byte)(s & 0xFF));
        _out.Add((byte)((s >> 8) & 0xFF));
    }
}

/// Bounded byte ring buffer with a lock (one writer thread, one reader thread).
sealed class RingBuffer
{
    private byte[] _data = new byte[1 << 16];
    private int _head; // write position
    private int _tail; // read position
    private int _count;
    private readonly object _lock = new();

    public int Count { get { lock (_lock) return _count; } }

    public void Write(byte[] buffer, int offset, int count)
    {
        lock (_lock)
        {
            EnsureCapacity(count);
            for (int i = 0; i < count; i++)
                _data[(_head + i) % _data.Length] = buffer[offset + i];
            _head = (_head + count) % _data.Length;
            _count += count;
        }
    }

    public byte[] Read(int count)
    {
        var outBuf = new byte[count];
        lock (_lock)
        {
            int n = Math.Min(count, _count);
            for (int i = 0; i < n; i++)
                outBuf[i] = _data[(_tail + i) % _data.Length];
            _tail = (_tail + n) % _data.Length;
            _count -= n;
            if (n < count) Array.Clear(outBuf, n, count - n); // pad with silence
        }
        return outBuf;
    }

    private void EnsureCapacity(int need)
    {
        if (need <= _data.Length / 2) return;
        var bigger = new byte[_data.Length * 2];
        int first = Math.Min(_count, _data.Length - _tail);
        Array.Copy(_data, _tail, bigger, 0, first);
        if (_count > first) Array.Copy(_data, 0, bigger, first, _count - first);
        _head = _count;
        _tail = 0;
        _data = bigger;
    }
}

// ---------------------------------------------------------------------------
// Device enumeration
// ---------------------------------------------------------------------------

static class DeviceScanner
{
    public sealed record DeviceInfo(string id, string name, string state);

    public static object Describe()
    {
        using var enumerator = new MMDeviceEnumerator();
        return new
        {
            type = "devices",
            render = List(enumerator, DataFlow.Render),
            capture = List(enumerator, DataFlow.Capture),
        };

        static List<DeviceInfo> List(MMDeviceEnumerator e, DataFlow flow)
        {
            var list = new List<DeviceInfo>();
            try
            {
                foreach (var d in e.EnumerateAudioEndPoints(flow, DeviceState.Active))
                    list.Add(new DeviceInfo(d.ID, d.FriendlyName, d.State.ToString()));
            }
            catch { /* enumerator unavailable */ }
            return list;
        }
    }

    public static void Dump()
    {
        using var enumerator = new MMDeviceEnumerator();
        Console.WriteLine("RENDER (interviewer / loopback):");
        foreach (var d in enumerator.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active))
            Console.WriteLine($"  {d.FriendlyName}  [{d.ID}]");
        Console.WriteLine("CAPTURE (mic):");
        foreach (var d in enumerator.EnumerateAudioEndPoints(DataFlow.Capture, DeviceState.Active))
            Console.WriteLine($"  {d.FriendlyName}  [{d.ID}]");
    }
}
