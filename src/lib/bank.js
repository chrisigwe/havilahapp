// Where somebody sends money they owe.
//
// Chris, 7 December 2026, giving Awka's account for the statement:
// "HAVILAH SUITE LTD AWKA / 2005430045 / FCMB".
//
// Keyed by BRANCH, and it returns nothing for a branch whose account is
// not known here. That silence is the point. A statement is read by a
// person about to move money, and Awka's account number printed at the
// foot of a Nnewi statement would send their payment to the wrong
// account with nothing on the page to warn them. A missing block is a
// phone call; a wrong account number is somebody else's money.
//
// Pure and import-free so node can test it, like payments.js and
// season.js.
const ACCOUNTS = {
  // Awka
  '8fc1e8e4-0522-5142-9fed-a1d7f02c374d': {
    name: 'HAVILAH SUITE LTD AWKA',
    number: '2005430045',
    bank: 'FCMB',
  },
  // Nnewi (76218ba0-3263-544c-a1c5-d068c83e555d) is deliberately absent
  // until its account is given. Nnewi statements print no bank block.
}

export function bankFor(branchId) {
  return ACCOUNTS[branchId] || null
}

// The rows a statement prints, in the order a person reads them off to
// their bank. Empty when the branch has no account on file.
export function bankRows(branchId) {
  const b = bankFor(branchId)
  if (!b) return []
  return [['Account name', b.name], ['Account number', b.number], ['Bank', b.bank]]
}
