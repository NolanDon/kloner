import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import Footer from "@/components/Footer";

const ACCENT = "#FF8D21";

export const metadata: Metadata = {
    title: "Terms",
    description:
        "Kloner terms and conditions: account usage, credits, exports, deployment, and your responsibility for third-party content you clone or publish.",
    alternates: { canonical: "https://kloner.app/terms" },
    openGraph: {
        title: "Terms",
        description:
            "Kloner terms and conditions: account usage, credits, exports, deployment, and your responsibility for third-party content you clone or publish.",
        url: "https://kloner.app/terms",
        siteName: "Kloner",
        type: "website",
        images: [{ url: "/images/opengraph.jpg", width: 1200, height: 630, alt: "Kloner AI website cloner" }],
    },
    twitter: {
        card: "summary_large_image",
        title: "Terms",
        description:
            "Kloner terms and conditions: account usage, credits, exports, deployment, and your responsibility for third-party content you clone or publish.",
        images: ["/images/opengraph.jpg"],
    },
};


const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
        {
            "@type": "WebPage",
            "@id": "https://kloner.app/terms",
            url: "https://kloner.app/terms",
            name: "Terms | Kloner",
            description: "Kloner terms and conditions: account usage, credits, exports, deployment, and your responsibility for third-party content you clone or publish.",
            isPartOf: { "@type": "WebSite", name: "Kloner", url: "https://kloner.app/" },
        },
        {
            "@type": "BreadcrumbList",
            itemListElement: [
                { "@type": "ListItem", position: 1, name: "Home", item: "https://kloner.app/" },
                { "@type": "ListItem", position: 2, name: "Terms", item: "https://kloner.app/terms" },
            ],
        },
    ],
};

export default function TermsPage(): JSX.Element {
    return (
        <main className="min-h-screen bg-white py-[80px] text-neutral-900">
            <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
            <NavBar />
            <div className="pt-28 pb-16 px-4">
                <div className="mx-auto max-w-3xl">
                    <div className="mb-8">
                        <span
                            className="inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold tracking-wide"
                            style={{ backgroundColor: "#fef3e7", color: ACCENT }}
                        >
                            Legal
                        </span>
                        <h1 className="mt-4 text-3xl sm:text-4xl font-semibold tracking-tight">
                            Terms and Conditions
                        </h1>
                        <p className="mt-2 text-sm text-neutral-600">
                            Last updated: 11 November 2026
                        </p>
                    </div>

                    <div className="space-y-8 text-sm leading-relaxed text-neutral-800">
                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                1. Acceptance of these Terms
                            </h2>
                            <p className="mt-2">
                                By creating an account, accessing, or using Kloner in any way,
                                you confirm that you have read, understood, and agree to be
                                bound by these Terms and Conditions and by any policies
                                referenced here, including our Privacy Policy.
                            </p>
                            <p className="mt-2">
                                If you do not agree with these Terms, you must not create an
                                account and must not use the service.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                2. Service Description
                            </h2>
                            <p className="mt-2">
                                Kloner provides tools to capture, preview, and customize web
                                pages based on URLs that you provide. The service is a
                                technical tool only. It does not grant you any rights to
                                third-party content, nor does it provide legal advice or legal
                                clearance for any use of that content.
                            </p>
                            <p className="mt-2">
                                Kloner does not monitor or pre-approve the URLs, sites, or
                                content you use with the service, and we do not review or
                                approve any cloned or generated projects you create. You are
                                solely responsible for how you use any previews, screenshots,
                                generated content, or exported projects produced by Kloner.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                2A. AI Features and Generated Output
                            </h2>
                            <p className="mt-2">
                                Kloner may use AI systems to analyze pages, generate or edit code and content, and assist with other
                                features. AI output can be inaccurate, incomplete, non-unique, or unsuitable for your purpose. You are
                                responsible for reviewing, testing, and securing output before you use, publish, or rely on it. Do not rely
                                on generated output as legal, financial, medical, or other professional advice, or for high-risk uses without
                                appropriate independent review and safeguards.
                            </p>
                            <p className="mt-2">
                                To provide an AI feature, we may send the prompt, relevant project files, source URL, or other information
                                needed for your request to the AI and infrastructure providers described in our Privacy Policy. Provider
                                terms may also apply. We do not promise that output is accurate, unique, free of third-party rights, or
                                suitable for a particular purpose.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                3. Eligibility
                            </h2>
                            <p className="mt-2">
                                You may only use Kloner if you are legally able to enter into a
                                binding agreement under the laws of your jurisdiction. By
                                creating an account, you represent and warrant that you meet
                                this requirement.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                4. Your Account
                            </h2>
                            <p className="mt-2">
                                You are responsible for maintaining the confidentiality of your
                                login credentials and for all activity that occurs under your
                                account. You must notify us promptly if you suspect any
                                unauthorized access to your account.
                            </p>
                            <p className="mt-2">
                                We may suspend or terminate your account at any time if we
                                reasonably believe that you have violated these Terms, are
                                using the service in an unlawful or abusive way, or are
                                creating risk or possible legal exposure for Kloner or others.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                5. URLs, Source Sites, and Content Ownership
                            </h2>
                            <p className="mt-2">
                                You are fully and solely responsible for every URL, domain, or
                                resource you submit to Kloner and for the way you use any
                                resulting previews, screenshots, or generated projects.
                            </p>
                            <ul className="mt-2 list-disc pl-5 space-y-1.5">
                                <li>
                                    You acknowledge that all third-party websites, trademarks,
                                    logos, designs, text, images, code, and other materials
                                    remain the property of their respective owners.
                                </li>
                                <li>
                                    You understand that Kloner does not grant you any license to
                                    use third-party content and does not verify that your use of
                                    any content is lawful.
                                </li>
                                <li>
                                    Any legal risk related to the URLs you provide, the content
                                    they contain, or how you use the output from Kloner rests
                                    entirely with you.
                                </li>
                            </ul>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                5A. Your Representations About URLs and Rights
                            </h2>
                            <p className="mt-2">
                                By submitting any URL, domain, or source site to Kloner, you
                                represent and warrant that:
                            </p>
                            <p className="mt-2">
                                You are responsible for any URLs you submit and for how you
                                use any cloned or generated sites.
                            </p>
                            <ul className="mt-2 list-disc pl-5 space-y-1.5">
                                <li>
                                    You own the website or have all rights, licenses,
                                    permissions, and authorizations necessary to access, copy,
                                    adapt, or otherwise use that site and its content with
                                    Kloner.
                                </li>
                                <li>
                                    Your use of Kloner with that site will not violate any
                                    applicable law, court order, contract, or third-party terms
                                    of use (including the site&apos;s own terms, policies, and
                                    robots or crawl rules).
                                </li>
                                <li>
                                    You will not use Kloner to copy, clone, reproduce, or
                                    derive from any site in a way that infringes any copyright,
                                    trademark, trade dress, trade secret, or other intellectual
                                    property or proprietary right.
                                </li>
                                <li>
                                    You will not submit URLs or content that you know, or
                                    reasonably should know, you are not permitted to copy,
                                    adapt, or reuse.
                                </li>
                            </ul>
                            <p className="mt-2">
                                These representations and warranties are ongoing. If at any
                                time you no longer have the necessary rights to use a site with
                                Kloner, you must stop using the service with that site and
                                delete any affected projects.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                6. Prohibited Use
                            </h2>
                            <p className="mt-2">
                                You must not use Kloner for any illegal, harmful, or abusive
                                purpose. This includes, without limitation:
                            </p>
                            <ul className="mt-2 list-disc pl-5 space-y-1.5">
                                <li>
                                    Violating any copyright, trademark, trade secret, or other
                                    intellectual property rights.
                                </li>
                                <li>
                                    Violating privacy, publicity, or other personal rights of
                                    third parties.
                                </li>
                                <li>
                                    Scraping, copying, or cloning websites where you do not have
                                    permission to do so under applicable law or the relevant
                                    site terms.
                                </li>
                                <li>
                                    Attempting to bypass technical protections, rate limits, or
                                    security measures on Kloner or on any third-party site.
                                </li>
                                <li>
                                    Uploading or transmitting malicious code, attempting to gain
                                    unauthorized access to any system, or interfering with the
                                    normal operation of Kloner.
                                </li>
                            </ul>
                            <p className="mt-2">
                                We may monitor use of the service for abuse, but we are not
                                obligated to do so. We may remove or disable access to any
                                content or project, and may suspend or terminate accounts, if
                                we reasonably believe there is a violation of these Terms or
                                that your use creates a legal or security risk.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                7. No Legal Advice
                            </h2>
                            <p className="mt-2">
                                Kloner is not a law firm and does not provide legal advice. Any
                                explanations, examples, documentation, or help content that you
                                see in the product or on related sites are for general
                                information only and are not tailored to your situation.
                            </p>
                            <p className="mt-2">
                                You are solely responsible for obtaining your own legal advice
                                regarding whether your use of any cloned or generated site is
                                lawful in your jurisdiction and under any relevant third-party
                                terms or policies.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                8. Plans, Credits, and Limits
                            </h2>
                            <p className="mt-2">
                                Kloner may offer free and paid plans with different limits on
                                usage, such as scan credits, AI credits, or the number of projects
                                you can create. Any such limits are described in your account
                                or on the pricing page and may change from time to time.
                            </p>
                            <p className="mt-2">
                                We may enforce usage limits or restrict features for
                                operational or security reasons, or if we suspect abuse or
                                misuse of the service.
                            </p>
                            <p className="mt-2">
                                Prices, billing intervals, included usage, and any applicable renewal or cancellation terms are shown at
                                checkout or in your account. You authorize the payment processor to charge the payment method you provide
                                for charges you incur. Unless applicable law requires otherwise or the checkout terms say otherwise, fees
                                are non-refundable. You remain responsible for taxes and government charges that apply to your purchase,
                                excluding taxes on Kloner’s net income. If a price or plan changes, we will give notice where required by
                                law before the change applies to a renewal or future purchase.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                8A. Your Content and Responsibilities
                            </h2>
                            <p className="mt-2">
                                You retain your rights in the prompts, files, URLs, project materials, and other content you submit to
                                Kloner. You give Kloner a limited, worldwide license to host, copy, transmit, modify as technically
                                necessary, and otherwise process that content only to provide, secure, and support the service,
                                and as described in our Privacy Policy. This license ends when the relevant content is deleted, except for
                                copies retained in backups or as needed for legal, security, or operational purposes.
                            </p>
                            <p className="mt-2">
                                You are responsible for ensuring you have the rights and permissions to submit content and for any personal
                                information you process through Kloner. Do not submit payment card numbers, government identification
                                numbers, health information, biometric data, or other highly sensitive personal information unless Kloner
                                has expressly agreed in writing to support that data. Kloner is not designed as a regulated system of
                                record for such information.
                            </p>
                            <p className="mt-2">
                                You are responsible for websites and applications you create or deploy using Kloner, including their
                                security, content, legal compliance, privacy notices, consents, and responses to requests from their users.
                                If you connect a third-party service, your use of it is also subject to that provider’s terms, and you are
                                responsible for the permissions and configuration you choose.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                9. Third-Party Services
                            </h2>
                            <p className="mt-2">
                                Kloner may integrate with or rely on third-party services such
                                as hosting providers, deployment platforms, analytics tools, and
                                payment processors. Your use of any third-party service is
                                subject to that third party&apos;s own terms and policies.
                            </p>
                            <p className="mt-2">
                                Kloner is not responsible for the acts, omissions, or policies
                                of any third-party service and has no control over their
                                availability, security, or performance.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                10. Data and Privacy
                            </h2>
                            <p className="mt-2">
                                Our handling of personal data is described in our Privacy
                                Policy, which explains what we collect, why we use it, the
                                providers who may process it, international transfers, and
                                privacy choices and rights. We process personal data on the
                                legal bases that apply under the relevant law; this section
                                does not replace any consent that the law specifically requires.
                            </p>
                            <p className="mt-2">
                                You are responsible for any personal data you upload or process
                                through Kloner and for complying with all applicable data
                                protection and privacy laws that apply to your use of the
                                service.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                11. Disclaimers
                            </h2>
                            <p className="mt-2">
                                Kloner and all related services are provided on an “as is” and
                                “as available” basis, without any warranty of any kind, whether
                                express, implied, or statutory. Without limiting the above, we
                                do not warrant that the service will be uninterrupted, secure,
                                or error-free, or that any output will be accurate, complete, or
                                legally permitted for your intended use.
                            </p>
                            <p className="mt-2">
                                To the maximum extent permitted by law, we disclaim all implied
                                warranties, including any implied warranties of
                                merchantability, fitness for a particular purpose, and
                                non-infringement.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                12. Limitation of Liability
                            </h2>
                            <p className="mt-2">
                                To the maximum extent permitted by law, Kloner, its owner, and
                                its affiliates will not be liable for any indirect, incidental,
                                special, consequential, or punitive damages, or for any loss of
                                profits, revenue, data, or business opportunities, arising out
                                of or related to your use of or inability to use the service,
                                even if we have been advised of the possibility of such
                                damages.
                            </p>
                            <p className="mt-2">
                                To the maximum extent permitted by law, our total cumulative
                                liability for any claim arising out of or relating to the
                                service will not exceed the greater of (a) the total amount you
                                paid for the service in the twelve months before the event
                                giving rise to the liability, or (b) one hundred United States
                                dollars (USD 100).
                            </p>
                            <p className="mt-2">
                                Some jurisdictions do not allow certain limitations of
                                liability. In those cases, these limitations apply only to the
                                extent permitted by the law of that jurisdiction.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                13. Indemnification
                            </h2>
                            <p className="mt-2">
                                You agree to indemnify, defend, and hold harmless Kloner, its
                                owner, and its affiliates from and against any claims, demands,
                                losses, damages, liabilities, costs, and expenses, including
                                reasonable legal fees, arising out of or related to:
                            </p>
                            <ul className="mt-2 list-disc pl-5 space-y-1.5">
                                <li>
                                    Your use of the service, including any URLs, sites, or
                                    content you submit.
                                </li>
                                <li>
                                    Any cloned or generated site, export, or project that you
                                    deploy, host, publish, or share, whether through our
                                    infrastructure or elsewhere.
                                </li>
                                <li>
                                    Your violation of these Terms, of any applicable law, or of
                                    any third-party right (including intellectual property,
                                    privacy, or contract rights).
                                </li>
                            </ul>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                14. Changes to the Service and to these Terms
                            </h2>
                            <p className="mt-2">
                                We may modify, suspend, or discontinue any part of the service
                                at any time. We may also update these Terms from time to time.
                                We will post the updated version on this page and update the
                                “Last updated” date. For material changes, we will provide
                                notice by email, in the service, or by another reasonable
                                means before they take effect where required by law.
                            </p>
                            <p className="mt-2">
                                Where permitted by law, continued use after updated Terms take
                                effect means you accept them. If you do not agree, stop using
                                Kloner and close your account. Where the law requires renewed
                                affirmative acceptance, we will ask you to accept the revised
                                Terms.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                15. Governing Law and Jurisdiction
                            </h2>
                            <p className="mt-2">
                                These Terms are governed by the laws of the Province of
                                Alberta and the federal laws of Canada applicable in Alberta,
                                without regard to conflict of law principles. Any dispute
                                arising out of or relating to these Terms or the service will
                                be subject to the exclusive jurisdiction of the courts located
                                in Calgary, Alberta, and you and we consent to personal
                                jurisdiction and venue in those courts.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                16. Complaints, Takedowns, and Repeat Infringers
                            </h2>
                            <p className="mt-2">
                                If we receive a complaint or notice that content created,
                                hosted, or deployed through Kloner infringes rights or violates
                                law, we may in our sole discretion remove, disable, or limit
                                access to that content, suspend or terminate the associated
                                account, and/or block the relevant URL or domain from further
                                use with Kloner.
                            </p>
                            <p className="mt-2">
                                We may take these actions without prior notice if we believe it
                                is reasonably necessary to protect third-party rights, comply
                                with law, or protect Kloner from legal or regulatory risk. We
                                review copyright and abuse reports under the process described
                                in our <a href="/legal/copyright" className="font-medium underline underline-offset-2">Copyright and Abuse Policy</a>.
                                We keep a record of substantiated notices and other reliable
                                evidence of infringement associated with an account. In
                                appropriate circumstances, including repeated or serious
                                violations, we may suspend or terminate that account. We
                                consider the available evidence and any response or appeal
                                before taking action where doing so is practical and lawful.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                17. Miscellaneous
                            </h2>
                            <p className="mt-2">
                                These Terms, together with any policies or documents that are
                                expressly incorporated by reference, constitute the entire
                                agreement between you and us regarding the service and
                                supersede any prior or contemporaneous agreements on that
                                subject.
                            </p>
                            <p className="mt-2">
                                If any provision of these Terms is found to be invalid or
                                unenforceable, that provision will be enforced to the maximum
                                extent permitted and the remaining provisions will remain in
                                full force and effect.
                            </p>
                            <p className="mt-2">
                                Our failure to enforce any right or provision of these Terms
                                will not be considered a waiver of that right or provision. You
                                may not assign or transfer these Terms or your rights or
                                obligations under them without our prior written consent. We
                                may assign these Terms without restriction, including in
                                connection with a merger, acquisition, or sale of assets.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-base font-semibold text-neutral-900">
                                18. Contact
                            </h2>
                            <p className="mt-2">
                                If you have questions about these Terms, reach us via our{" "}
                                <a
                                    href="/contact"
                                    className="font-medium underline underline-offset-2"
                                    style={{ color: ACCENT }}
                                >
                                    contact page
                                </a>
                                .
                            </p>
                        </section>
                    </div>
                </div>
            </div>

            <Footer />
        </main>
    );
}
