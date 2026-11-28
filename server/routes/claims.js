import crypto from 'node:crypto';
import { Router } from 'express';
import Claim from '../models/Claim.js';
import Item from '../models/Item.js';
import Match from '../models/Match.js';
import { protect } from '../middleware/auth.js';
import { publishMatchUpdates } from '../services/matchEvents.js';
import { scoreItemPair } from '../services/visionMatcher.js';

const router = Router();

router.get('/', protect, async (req, res, next) => {
  try {
    const claims = await Claim.find({ $or: [{ claimant: req.user._id }, { ownerOrFinder: req.user._id }] }).select('+handoverCode')
      .populate({ path: 'item', select: '-embedding' })
      .populate('match')
      .populate('claimant', 'name department')
      .populate('ownerOrFinder', 'name department')
      .sort({ updatedAt: -1 }).lean();
    for (const claim of claims) {
      if (String(claim.ownerOrFinder._id) !== String(req.user._id)) claim.handoverCode = null;
    }
    return res.json({ claims });
  } catch (error) {
    return next(error);
  }
});

router.post('/', protect, async (req, res, next) => {
  try {
    const { itemId, lostItemId, matchId, verificationAnswer } = req.body;
    if (typeof verificationAnswer !== 'string' || !verificationAnswer.trim()) {
      return res.status(400).json({ message: 'Provide an answer to help verify your claim.' });
    }
    const item = await Item.findOne({ _id: itemId, deletedAt: null }).select('+embedding');
    if (!item) return res.status(404).json({ message: 'Item not found.' });
    if (item.type !== 'found' || !['open', 'matched'].includes(item.status)) {
      return res.status(409).json({ message: 'This found item is not available to claim.' });
    }
    if (item.postedBy.equals(req.user._id)) {
      return res.status(400).json({ message: 'You cannot claim an item you reported.' });
    }
    let lostItem = null;
    if (lostItemId) {
      lostItem = await Item.findOne({
        _id: lostItemId,
        postedBy: req.user._id,
        type: 'lost',
        status: { $in: ['open', 'matched'] },
        deletedAt: null
      }).select('+embedding');
      if (!lostItem) return res.status(400).json({ message: 'Choose one of your open lost reports to link this claim.' });
    }
    let match = null;
    if (matchId) {
      match = await Match.findById(matchId);
      if (!match || String(match.foundItem) !== String(item._id)) {
        return res.status(400).json({ message: 'That match does not belong to this item.' });
      }
      if (lostItem && !lostItem._id.equals(match.lostItem)) {
        return res.status(400).json({ message: 'That match does not belong to the selected lost report.' });
      }
      if (!lostItem) {
        lostItem = await Item.findOne({
          _id: match.lostItem,
          postedBy: req.user._id,
          type: 'lost',
          deletedAt: null
        }).select('+embedding');
        if (!lostItem) return res.status(403).json({ message: 'Only the lost-item reporter can link this match to a claim.' });
      }
      const activeReports = await Item.countDocuments({
        _id: { $in: [match.lostItem, match.foundItem] },
        deletedAt: null
      });
      if (activeReports !== 2) {
        return res.status(409).json({ message: 'That match includes a report that has been removed.' });
      }
    }
    const existing = await Claim.findOne({ item: item._id, claimant: req.user._id, status: { $in: ['pending', 'approved'] } });
    if (existing) return res.status(409).json({ message: 'You already have an active claim for this item.' });
    if (lostItem && !match) {
      const scores = scoreItemPair(lostItem, item);
      match = await Match.findOneAndUpdate(
        { lostItem: lostItem._id, foundItem: item._id },
        { $set: { ...scores, source: 'claim', status: 'pending' } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    }
    const claim = await Claim.create({
      item: item._id,
      match: match?._id || null,
      claimant: req.user._id,
      ownerOrFinder: item.postedBy,
      verificationAnswer: verificationAnswer.trim()
    });
    if (match) publishMatchUpdates();
    return res.status(201).json({ claim: await claim.populate([{ path: 'item', select: '-embedding' }, { path: 'match' }, { path: 'claimant', select: 'name' }, { path: 'ownerOrFinder', select: 'name' }]) });
  } catch (error) {
    return next(error);
  }
});

router.patch('/:id/status', protect, async (req, res, next) => {
  try {
    const { status } = req.body;
    if (!['approved', 'rejected'].includes(status)) {
      return res.status(400).json({ message: 'Status must be approved or rejected.' });
    }
    const claim = await Claim.findById(req.params.id).populate('item');
    if (!claim) return res.status(404).json({ message: 'Claim not found.' });
    if (!claim.ownerOrFinder.equals(req.user._id) && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Only the reporter can decide this claim.' });
    }
    if (status === 'approved' && !claim.item) {
      return res.status(404).json({ message: 'The item for this claim could not be found.' });
    }
    if (claim.status === status) {
      const currentClaim = await Claim.findById(claim._id).select('+handoverCode')
        .populate({ path: 'item', select: '-embedding' })
        .populate('claimant', 'name')
        .populate('ownerOrFinder', 'name');
      return res.json({ claim: currentClaim });
    }
    if (claim.status !== 'pending') return res.status(409).json({ message: 'This claim has already been decided.' });

    if (status === 'approved') {
      const handoverCode = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
      const approvedClaim = await Claim.findOneAndUpdate(
        { _id: claim._id, status: 'pending' },
        { $set: { status: 'approved', handoverCode } },
        { new: true }
      );
      if (!approvedClaim) {
        const currentClaim = await Claim.findById(claim._id).select('+handoverCode')
          .populate({ path: 'item', select: '-embedding' })
          .populate('claimant', 'name')
          .populate('ownerOrFinder', 'name');
        if (currentClaim?.status === status) return res.json({ claim: currentClaim });
        return res.status(409).json({ message: 'This claim has already been decided.' });
      }

      try {
        const item = await Item.findOneAndUpdate(
          { _id: claim.item?._id, deletedAt: null, status: { $in: ['open', 'matched', 'claimed'] } },
          { $set: { status: 'claimed' } },
          { new: true }
        );
        if (!item) {
          await Claim.updateOne(
            { _id: claim._id, status: 'approved', handoverCode },
            { $set: { status: 'pending', handoverCode: null } }
          );
          return res.status(409).json({ message: 'This item is no longer available for handover.' });
        }
      } catch (error) {
        await Claim.updateOne(
          { _id: claim._id, status: 'approved', handoverCode },
          { $set: { status: 'pending', handoverCode: null } }
        );
        throw error;
      }
    } else {
      const rejectedClaim = await Claim.findOneAndUpdate(
        { _id: claim._id, status: 'pending' },
        { $set: { status: 'rejected' } },
        { new: true }
      );
      if (!rejectedClaim) {
        const currentClaim = await Claim.findById(claim._id).select('+handoverCode')
          .populate({ path: 'item', select: '-embedding' })
          .populate('claimant', 'name')
          .populate('ownerOrFinder', 'name');
        if (currentClaim?.status === status) return res.json({ claim: currentClaim });
        return res.status(409).json({ message: 'This claim has already been decided.' });
      }
    }

    const result = await Claim.findById(claim._id).select('+handoverCode')
      .populate({ path: 'item', select: '-embedding' })
      .populate('claimant', 'name')
      .populate('ownerOrFinder', 'name');
    return res.json({ claim: result });
  } catch (error) {
    return next(error);
  }
});

router.post('/:id/messages', protect, async (req, res, next) => {
  try {
    const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
    if (!text || text.length > 1000) return res.status(400).json({ message: 'Message must contain 1–1000 characters.' });
    const claim = await Claim.findById(req.params.id).populate('claimant ownerOrFinder', 'name');
    if (!claim) return res.status(404).json({ message: 'Claim not found.' });
    const isParticipant = claim.claimant._id.equals(req.user._id) || claim.ownerOrFinder._id.equals(req.user._id);
    if (!isParticipant && req.user.role !== 'admin') return res.status(403).json({ message: 'Only claim participants can message.' });
    if (['rejected', 'completed'].includes(claim.status)) return res.status(409).json({ message: 'This claim conversation is closed.' });
    claim.messages.push({ sender: req.user._id, senderName: req.user.name, text });
    await claim.save();
    return res.status(201).json({ claim });
  } catch (error) {
    return next(error);
  }
});

router.post('/:id/complete', protect, async (req, res, next) => {
  try {
    const { handoverCode } = req.body;
    if (typeof handoverCode !== 'string' || !/^\d{6}$/.test(handoverCode)) {
      return res.status(400).json({ message: 'Enter the six-digit handover code.' });
    }
    const claim = await Claim.findById(req.params.id).select('+handoverCode');
    if (!claim) return res.status(404).json({ message: 'Claim not found.' });
    if (!claim.claimant.equals(req.user._id) && !claim.ownerOrFinder.equals(req.user._id) && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Only claim participants can complete the handover.' });
    }
    if (claim.status === 'completed') {
      return res.json({ claim: await Claim.findById(claim._id).populate('item', '-embedding') });
    }
    if (claim.status !== 'approved') {
      return res.status(409).json({ message: 'This claim has not been approved for handover.' });
    }
    if (claim.handoverCode !== handoverCode) {
      return res.status(400).json({ message: 'The handover code is incorrect.' });
    }

    const item = await Item.findByIdAndUpdate(claim.item, { status: 'resolved' });
    if (!item) return res.status(404).json({ message: 'The item for this claim could not be found.' });

    const completedClaim = await Claim.findOneAndUpdate(
      { _id: claim._id, status: 'approved', handoverCode },
      { $set: { status: 'completed', handoverCode: null } },
      { new: true }
    );
    if (!completedClaim) {
      const currentClaim = await Claim.findById(claim._id);
      if (currentClaim?.status === 'completed') {
        return res.json({ claim: await currentClaim.populate('item', '-embedding') });
      }
      if (currentClaim?.status !== 'approved') {
        return res.status(409).json({ message: 'This claim has not been approved for handover.' });
      }
      return res.status(400).json({ message: 'The handover code is incorrect.' });
    }
    return res.json({ claim: await completedClaim.populate('item', '-embedding') });
  } catch (error) {
    return next(error);
  }
});

export default router;
