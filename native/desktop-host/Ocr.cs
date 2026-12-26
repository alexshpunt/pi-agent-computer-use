using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;

internal static class PiOcr {
    // Resolve WinRT metadata at runtime. Building the helper needs Windows' Framework compiler, not a separate SDK.
    static Type WinRt(string name, string contract) {
        return Type.GetType(name + ", " + contract + ", ContentType=WindowsRuntime", true);
    }
    static object Call(Type type, object instance, string name, params object[] args) {
        var methods = type.GetMethods(BindingFlags.Public | (instance == null ? BindingFlags.Static : BindingFlags.Instance));
        foreach (var method in methods) {
            var parameters = method.GetParameters();
            if (method.Name == name && parameters.Length == args.Length &&
                parameters.Select((parameter, index) => parameter.ParameterType.IsInstanceOfType(args[index])).All(matches => matches))
                return method.Invoke(instance, args);
        }
        throw new MissingMethodException(type.FullName, name);
    }
    static object Get(Type type, object instance, string name) { return type.GetProperty(name).GetValue(instance, null); }

    static object Await(object operation, Type result) {
        var extensions = Type.GetType("System.WindowsRuntimeSystemExtensions, System.Runtime.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089", true);
        var asTask = extensions.GetMethods().Single(method => method.Name == "AsTask" && method.IsGenericMethodDefinition &&
            method.GetParameters().Length == 1 && method.GetParameters()[0].ParameterType.Name == "IAsyncOperation`1");
        var task = (Task)asTask.MakeGenericMethod(result).Invoke(null, new[] { operation });
        task.GetAwaiter().GetResult();
        return Get(task.GetType(), task, "Result");
    }

    public static object Read(string path) {
        var fileType = WinRt("Windows.Storage.StorageFile", "Windows.Storage");
        var access = WinRt("Windows.Storage.FileAccessMode", "Windows.Storage");
        var streamType = WinRt("Windows.Storage.Streams.IRandomAccessStream", "Windows.Storage.Streams");
        var decoderType = WinRt("Windows.Graphics.Imaging.BitmapDecoder", "Windows.Graphics");
        var bitmapType = WinRt("Windows.Graphics.Imaging.SoftwareBitmap", "Windows.Graphics");
        var engineType = WinRt("Windows.Media.Ocr.OcrEngine", "Windows.Foundation");
        var resultType = WinRt("Windows.Media.Ocr.OcrResult", "Windows.Foundation");
        var lineType = WinRt("Windows.Media.Ocr.OcrLine", "Windows.Foundation");
        var wordType = WinRt("Windows.Media.Ocr.OcrWord", "Windows.Foundation");
        var file = Await(Call(fileType, null, "GetFileFromPathAsync", path), fileType);
        var stream = Await(Call(fileType, file, "OpenAsync", Enum.Parse(access, "Read")), streamType);
        var lines = new List<object>();
        try {
            var decoder = Await(Call(decoderType, null, "CreateAsync", stream), decoderType);
            var bitmap = Await(Call(decoderType, decoder, "GetSoftwareBitmapAsync"), bitmapType);
            try {
                var engine = Call(engineType, null, "TryCreateFromUserProfileLanguages");
                if (engine == null) throw new InvalidOperationException("Windows OCR has no installed recognition language.");
                var result = Await(Call(engineType, engine, "RecognizeAsync", bitmap), resultType);
                foreach (var line in (IEnumerable)Get(resultType, result, "Lines")) {
                    var words = ((IEnumerable)Get(lineType, line, "Words")).Cast<object>().Select(word => {
                        var rect = Get(wordType, word, "BoundingRect");
                        var type = rect.GetType();
                        return new { text = Get(wordType, word, "Text"), x = Convert.ToInt32(Get(type, rect, "X")), y = Convert.ToInt32(Get(type, rect, "Y")),
                            width = Convert.ToInt32(Get(type, rect, "Width")), height = Convert.ToInt32(Get(type, rect, "Height")) };
                    }).ToArray();
                    if (words.Length == 0) continue;
                    int x = words.Min(word => word.x), y = words.Min(word => word.y);
                    lines.Add(new { text = Get(lineType, line, "Text"), x = x, y = y,
                        width = words.Max(word => word.x + word.width) - x, height = words.Max(word => word.y + word.height) - y, words = words });
                }
            } finally { var disposable = bitmap as IDisposable; if (disposable != null) disposable.Dispose(); }
        } finally { var disposable = stream as IDisposable; if (disposable != null) disposable.Dispose(); }
        return lines;
    }
}
