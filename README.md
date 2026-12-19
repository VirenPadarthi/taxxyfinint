# Taxxy

### Open-source financial document intelligence

Taxxy is an AI-powered workspace for extracting, reading, and understanding financial documents in one place.

Instead of switching between document viewers, extraction tools, and AI chat interfaces, Taxxy brings the workflow together: upload a financial document, extract its contents, inspect the document, and interact with the information through an integrated AI assistant.

## What Taxxy Does

* 📄 **Financial Document Extraction** — Extract structured information from uploaded financial documents.
* 🔎 **Document Reading** — Read and inspect extracted document content in a focused interface.
* 🤖 **Integrated AI Assistant** — Ask questions about document content through the built-in GPT-powered interface.
* 🧠 **Document Understanding** — Use AI to interpret and reason over extracted financial information.
* 📂 **Centralized Workspace** — Keep document processing and AI interaction in one workflow.

## Why Taxxy?

Financial documents are often difficult to work with because the information is buried inside PDFs, tables, statements, and other structured documents.

Taxxy is designed around a simple workflow:

**Upload → Extract → Read → Ask → Understand**

The goal is to make financial-document analysis faster and more accessible without forcing users to manually move information between multiple tools.

## Product

Taxxy is currently focused on the core document-intelligence workflow.

The application is being developed as an open-source project, with the goal of expanding its document processing, AI capabilities, and financial analysis features over time.

## Screenshots

Screenshots will be added as the interface evolves.

## Tech Stack

The project is built as a modern web application with an AI-powered document-processing workflow.

Current technologies and integrations are documented directly in the repository as the project evolves.

## Getting Started

Clone the repository:

```bash
git clone <YOUR-GITHUB-REPOSITORY-URL>
cd taxxy
```

Install dependencies:

```bash
npm install
```

Start the development server:

```bash
npm run dev
```

The application will then be available through the local development server.

## Project Status

Taxxy is an actively developed project.

The current version focuses on:

* Financial document extraction
* Document viewing and reading
* AI-assisted document interaction
* A unified document-analysis workflow

More capabilities will be added as development continues.

## No-login guest app (`guest/`)

`guest/` contains the public, account-free version of TAXXY.

- **GitHub Pages edition (default).** Runs entirely in the visitor's browser: documents never leave the tab except to the AI service the visitor chooses with their own free key (Groq for their documents, Gemini only for synthetic samples). It's deployed by `.github/workflows/pages.yml`. See `guest/docs/PAGES_EDITION.md`.
- **Server edition (optional).** A Cloudflare Worker with temporary server-side sessions and deletion. See `guest/README.md`.

The account-based app in `src/` is unchanged.

## Contributing

Contributions, ideas, issues, and improvements are welcome.

If you find a bug or have an idea for improving Taxxy, open an issue or submit a pull request.

## License

See the repository license for the current licensing terms.
