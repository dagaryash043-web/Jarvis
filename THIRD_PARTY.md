# Third-party components

The bundled provider catalog and logos come from models.dev. Their separate MIT notice is in [server/catalog-licence.txt](server/catalog-licence.txt). Provider and product names belong to their respective owners.

Application dependencies are listed in [package-lock.json](package-lock.json) and installer dependencies in [installer/package-lock.json](installer/package-lock.json). They keep their own licenses. Review the included license files for the exact dependency versions before distributing binaries.

The Windows build copies the companion Magma source and MIT notice, plus the [Python 3.14.5 embeddable distribution](https://www.python.org/downloads/release/python-3145/) with its LICENSE.txt into resources/backend. Source users provide Magma separately. GPU libraries, optional command-line agents, model weights, Android SDKs and voice runtimes remain separate.

The optional WhatsApp link uses [Baileys](https://github.com/WhiskeySockets/Baileys) under its MIT license. This connector is unofficial. Jarvis does not bundle WhatsApp or provide a WhatsApp account. Catalog weights come from [Qwen](https://huggingface.co/Qwen) and [Abiray](https://huggingface.co/Abiray/Muse-Glimmer-1.5-30B-Uncensored-abliterated-i1-GGUF). Review the publisher's model terms before use or redistribution. The source release excludes weights, credentials, signing material and built binaries.

The plugin picker uses original letter icons in this public source tree. Downloaded third-party favicons are excluded.
