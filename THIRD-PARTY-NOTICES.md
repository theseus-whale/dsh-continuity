# Third-party notices

## Embedding model

```text
Model: Xenova/bge-small-zh-v1.5
Files: config.json, tokenizer.json, tokenizer_config.json,
       onnx/model_quantized.onnx
Runtime: @huggingface/transformers (ONNX/WASM)
```

The model weights retain their upstream license. The npm package excludes
the model artifacts. The plugin license does not cover the weights.

Upstream model card:

```text
https://huggingface.co/Xenova/bge-small-zh-v1.5
```

## Runtime dependencies

The plugin declares DSH/Cordis packages as peer dependencies. They are provided
by the DeepSeek Harness installation, not bundled here. Their licenses remain
with their respective authors.

## Earlier MIT-licensed code

This distribution uses MITNC-1.0 as described in LICENSE. The following
notice applies only to material inherited from previously MIT-licensed
versions of dsh-continuity through 5.1.24. It preserves existing permissions
for that material and does not grant an MIT license to new changes in 5.1.25.

```text
MIT License

Copyright (c) 2026 dsh-continuity contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
