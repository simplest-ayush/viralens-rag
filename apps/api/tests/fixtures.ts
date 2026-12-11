/** Each page is ~100 tokens with its own vocabulary, so every page becomes its own chunk in tests. */
export const CONTRACT_PAGES = [
  'Employment Agreement between Acme Robotics and Jordan Rivera. This agreement begins on the first of March and describes the duties of the Senior Engineer role. The employee reports to the Director of Engineering and works from the Lisbon office. Working hours are forty hours per week with flexible scheduling. The employee agrees to follow the company handbook and the code of conduct at all times while representing Acme Robotics in front of customers and partners.',
  'Termination conditions. Either party may terminate this agreement by giving thirty days written notice to the other party. The company may terminate immediately for gross misconduct, fraud, or a serious breach of confidentiality. Upon termination the employee must return all laptops, badges and confidential materials within five business days. Accrued but unused vacation is paid out after termination according to local law.',
  'Compensation and payment. The annual salary is ninety thousand euros, paid in twelve monthly instalments. Salary payment deadlines fall on the twenty fifth day of each month. Expense reimbursements are settled within fourteen days of an approved claim. A yearly bonus of up to ten percent depends on performance goals agreed with the manager every January.',
];

export const HANDBOOK_TEXT = `# Remote Work Handbook

Remote employees receive a home office stipend of five hundred dollars every year for desks, chairs and monitors.

## Security

All laptops must use full disk encryption and a hardware security key. Lost devices have to be reported to the security team within one hour.

## Travel

Team offsites happen twice a year. Flights are booked through the travel portal at least three weeks in advance.
`;

export const SECRET_TEXT =
  'Project Nightingale confidential memo. The zebra acquisition budget is seven million dollars and the launch codename is Saffron Falcon. Only the board may read this memo about the zebra acquisition.';
