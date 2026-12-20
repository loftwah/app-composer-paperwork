# Security

PDFs/signatures are local session data. No server upload or content analytics. Scripts, workers, fonts and PDF rendering resources are bundled. CSP limits scripts/requests to this origin and prohibits arbitrary frames, objects and form submission. Embedded PDF actions are never executed and export removes actions. File, page, image, widget, ink and render limits bound ordinary inputs; this is not a claim that every malformed PDF is harmless.

Report vulnerabilities privately through the repository owner's GitHub security contact. Do not include real documents, signatures, credentials or personal data in public reports. Encrypted, certificate-signed and longer PDFs open for reading and search only, up to 500 pages and 30 MB. PDF.js handles password entry locally. Paperwork does not verify certificate signatures. XFA forms are unsupported.
