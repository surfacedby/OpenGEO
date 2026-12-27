# Source provenance

This page records where AsCited's code, design and connection marks come from. For dependency licenses, see [third-party notices](../THIRD_PARTY_NOTICES.md).

## Application and design

AsCited was authored as an independent application with a separate runtime and database. No production infrastructure, private analysis implementation, private prompt library, customer data or hosted database dependency was extracted.

AsCited uses Inter typography, green `#00624e` and neutral surfaces. The workspace components were built for this application. The [original mark](../brand/identity.json) repeats one custom quotation shape. The wordmark uses outlines from [Inter Bold](../assets/Inter-OFL.txt).

## Libraries and protocol implementation

Third-party libraries are installed from their public packages and recorded in `package-lock.json`. Preserve their notices. The ChatGPT adapter implements the documented protocol independently; it does not depend on a sample DevKit.

Every future extraction must record its ownership, dependencies, license, privacy review and portable replacement for hosted functionality before copying.

## Connection marks

The SurfacedBy connection icon uses owned geometry from the publicly available SurfacedBy wordmark. It identifies the optional provider connection. No private code or asset metadata is included.

The OpenAI identifier path comes from Simple Icons 13.21.0, `icons/openai.svg`, under CC0-1.0. Provider marks identify optional connections and do not imply endorsement. AsCited has its own [product mark](brand.md).

Bundled Gemini and Perplexity marks use Simple Icons geometry. Claude, xAI and DeepSeek marks use the public CC0 logo collection maintained by Gilbarbara. The Google AI Mode indicator is owned public geometry. Only reviewed SVG geometry and brand colors were extracted. No scripts, external references or private metadata are included. For SurfacedBy, the connected account's capabilities determine which engines are available.
