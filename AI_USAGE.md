# AI usage log

This project was developed with ChatGPT/Codex assistance. The requirements, presentation preferences and submission checklist came from the project owner. The assistant helped implement the backend and frontend, generated tests and documentation, and assisted with GitHub and Vercel deployment. The owner reviewed the frontend and requested revisions.

The prompts below are paraphrased from the interaction for readability; they are not verbatim transcripts or a record of independently completed coding work.

| Stage | Request (paraphrased) | Assistance and outcome |
| --- | --- | --- |
| Initial build | Build the Tomato Live order dispatch backend from the brief. Preserve every required API route, evaluator hook and payment-signature format. | Assistant produced the application modules, database schema, API contract, concurrent dispatch implementation and support pipeline. |
| Delivery | Publish a public GitHub repository and a working Vercel deployment. | Assistant helped create the repository, configure hosting and connect the database. |
| Interface direction | Use a Figma-led interface with a restrained complementary palette. Avoid generic AI-style colors, glass effects and typography. | Assistant designed and implemented the operational frontend using that direction. |
| Review and revision | The first frontend felt generic, especially the buttons and font. Improve the typography, controls and overall visual quality. | Assistant revised the layout and styling. The owner reviewed the new version and said it was better. |
| Verification | Check whether the application is ready to submit, including tests and live functionality. | Assistant checked the CI run, simulator results and deployed application. |
| Submission review | Audit the repository against the submission checklist. Make the README and architecture documentation clear, and document the actual requests and assistance. | Assistant updated the documentation and explained outstanding submission requirements and limitations. |

## Verification evidence

- [Backend tests and simulator workflow](.github/workflows/ci.yml)
- [Successful CI run](https://github.com/Aayush10016/tomato-live/actions/runs/50856645432): five tests passed, 300 simulated orders delivered with 100 riders.
- [Architecture](ARCHITECTURE.md): transaction boundaries, data model, worker lifecycle and limitations.
- [Live demo](https://tomato-live-roan.vercel.app) and [API docs](https://tomato-live-roan.vercel.app/docs).

The owner should independently review the source, reproduce the tests, and be able to explain the transaction locks, offer expiry, location store and support tools before making any authorship or understanding declaration.
