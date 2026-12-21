const express = require('express');
const router = express.Router();
const { isAuthenticatedUser } = require('../middleware/auth');
const {
  createChecklist,
  getChecklists,
  markItemDone,
  updateItemComment,
  getLastComments,
  adminReview,
  getOverdueDismissals,
  dismissOverdueAlert,
} = require('../controllers/checklistController');

router.use(isAuthenticatedUser);

router.route('/').post(createChecklist).get(getChecklists);
router.route('/overdue-dismissals').get(getOverdueDismissals).post(dismissOverdueAlert);
router.route('/last-comments').get(getLastComments);
router.route('/:id/item').put(markItemDone);
router.route('/:id/item-comment').put(updateItemComment);
router.route('/:id/review').put(adminReview);

module.exports = router;
